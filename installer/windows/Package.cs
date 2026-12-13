using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace ModelMeshSetup {
  internal sealed class PackageEntry {
    internal readonly string Name, Hash;
    internal readonly int Size;
    internal PackageEntry(string name, int size, string hash) { Name = name; Size = size; Hash = hash; }
  }

  internal static class Package {
    internal static Stream Embedded() {
      return Assembly.GetExecutingAssembly().GetManifestResourceStream("ModelMesh.OfflineBundle")
        ?? throw new InvalidDataException("The embedded ModelMesh archive is missing.");
    }

    internal static void Validate(Stream archive) {
      if (archive.Length != ReleaseData.BundleBytes || Hash(archive) != ReleaseData.BundleHash)
        throw new InvalidDataException("The embedded installer package failed its SHA-256 check. Obtain a verified copy of ModelMesh Setup.");
      archive.Position = 0;
    }

    internal static string Hash(Stream data) {
      using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "").ToLowerInvariant();
    }

    internal static void Extract(Stream archive, string target, CancellationToken cancel) {
      var expected = ReleaseData.Files.ToDictionary(file => file.Name, StringComparer.Ordinal);
      var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      var header = new byte[512];
      var block = new byte[65536];
      using (var gzip = new GZipStream(archive, CompressionMode.Decompress, true)) {
        while (true) {
          cancel.ThrowIfCancellationRequested();
          ReadExactly(gzip, header, header.Length);
          if (header.All(value => value == 0)) {
            ReadExactly(gzip, header, header.Length);
            if (header.Any(value => value != 0) || gzip.ReadByte() != -1)
              throw new InvalidDataException("Unexpected data after the embedded release entries.");
            break;
          }
          var name = Field(header, 0, 100);
          var size = Number(header, 124, 12);
          var checksum = header.Select((value, index) => index >= 148 && index < 156 ? 32 : (int)value).Sum();
          if (Field(header, 257, 6) != "ustar" || header[156] != '0' ||
              checksum != Number(header, 148, 8) || header.Skip(345).Take(155).Any(value => value != 0) ||
              !Regex.IsMatch(name, @"^[A-Za-z0-9][A-Za-z0-9._/-]*\z") ||
              name.Split('/').Any(piece => piece == "" || piece == "." || piece == ".." || piece.EndsWith(".")) ||
              !names.Add(name))
            throw new InvalidDataException("The embedded release contains an unsafe archive entry.");

          PackageEntry file;
          if (expected.TryGetValue(name, out file)) {
            if (size != file.Size) throw new InvalidDataException("An embedded file has the wrong size.");
          } else if ((name != "release-manifest.json" && name != "checksums.sha256") || size < 1 || size > 256000) {
            throw new InvalidDataException("The embedded release contains an unexpected file.");
          }

          var destination = Path.GetFullPath(Path.Combine(target, name.Replace('/', Path.DirectorySeparatorChar)));
          if (!destination.StartsWith(target + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("An archive entry escapes the setup directory.");
          SecurePaths.EnsureDirectory(Path.GetDirectoryName(destination));
          using (var output = new FileStream(destination, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None)) {
            for (var remaining = size; remaining > 0;) {
              cancel.ThrowIfCancellationRequested();
              var count = Math.Min(remaining, block.Length);
              ReadExactly(gzip, block, count);
              output.Write(block, 0, count);
              remaining -= count;
            }
            output.Position = 0;
            if (file != null && Hash(output) != file.Hash) throw new InvalidDataException("An embedded file failed its SHA-256 check.");
          }
          ReadExactly(gzip, block, (512 - size % 512) % 512);
        }
      }
      if (!expected.Keys.All(names.Contains) || !names.Contains("release-manifest.json") || !names.Contains("checksums.sha256"))
        throw new InvalidDataException("An expected release entry is missing.");
    }

    private static string Field(byte[] value, int offset, int size) {
      return Encoding.ASCII.GetString(value, offset, size).TrimEnd('\0', ' ');
    }
    private static int Number(byte[] value, int offset, int size) {
      var field = Field(value, offset, size).TrimStart(' ');
      if (!Regex.IsMatch(field, "^[0-7]+$")) throw new InvalidDataException("Invalid embedded archive size or checksum.");
      try { return Convert.ToInt32(field, 8); }
      catch (OverflowException) { throw new InvalidDataException("An embedded archive field exceeds its allowed size."); }
    }
    private static void ReadExactly(Stream input, byte[] value, int size) {
      for (var n = 0; n < size;) {
        var read = input.Read(value, n, size - n);
        if (read == 0) throw new EndOfStreamException("The embedded release is truncated.");
        n += read;
      }
    }
  }

  internal static class SecurePaths {
    internal static bool LocalAbsolute(string path) {
      return !String.IsNullOrWhiteSpace(path) && Regex.IsMatch(path, @"^[A-Za-z]:[\\/]");
    }
    internal static void EnsureDirectory(string directory) {
      if (!LocalAbsolute(directory)) throw new IOException("Setup requires a local absolute directory.");
      directory = Path.GetFullPath(directory);
      var parent = Path.GetDirectoryName(directory);
      if (parent != null) EnsureDirectory(parent);
      if (!Directory.Exists(directory)) Directory.CreateDirectory(directory);
      var attributes = File.GetAttributes(directory);
      if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
        throw new IOException("Setup refuses to use a directory link or reparse point: " + directory);
    }
    internal static string PrivateDirectory(string parent) {
      EnsureDirectory(parent);
      var acl = new DirectorySecurity();
      acl.SetAccessRuleProtection(true, false);
      using (var identity = WindowsIdentity.GetCurrent())
        Allow(acl, identity.User);
      Allow(acl, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null));
      var directory = Path.Combine(parent, "setup-" + Guid.NewGuid().ToString("N"));
      Directory.CreateDirectory(directory, acl);
      return directory;
    }
    internal static void CheckExistingPath(string path) {
      for (var current = Path.GetFullPath(path); current != null; current = Path.GetDirectoryName(current)) {
        try {
          if (File.GetAttributes(current).HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("Setup refuses to use a linked location: " + current);
        } catch (FileNotFoundException) { } catch (DirectoryNotFoundException) { }
      }
    }
    private static void Allow(DirectorySecurity acl, SecurityIdentifier sid) {
      acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
        InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
    }
  }
}
