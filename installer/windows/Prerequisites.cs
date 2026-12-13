using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

namespace ModelMeshSetup {
  internal sealed class SetupPaths {
    internal readonly string Local, Roaming, Profile, Root, Staging, Project;
    internal SetupPaths(string local, string roaming, string profile, string project = null) {
      Local = local; Roaming = roaming; Profile = profile; Project = project;
      Root = Path.Combine(Local, "ModelMesh");
      Staging = Path.Combine(Local, "ModelMesh Setup");
    }
    internal static SetupPaths Current() {
      return new SetupPaths(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
    }
  }

  internal sealed class Requirements {
    internal const long RequiredSpace = 256L * 1024 * 1024;
    internal string Windows, Architecture, Node, NodeVersion, Npm, NpmVersion, Git, GitVersion, Codex, Claude, ClaudeConfig, CodexConfig, StateConfig, Error;
    internal long? FreeBytes;
    internal bool Supported;
    internal bool Ready { get { return Blocker == null; } }
    internal string Blocker {
      get {
        var issues = new List<string>();
        if (Error != null) issues.Add(Error);
        if (!Supported) issues.Add("Setup requires Windows 11 on x64 or Arm64.");
        if (Node == null) issues.Add(NodeVersion == null ? "Node.js 24 or newer was not found." :
          "Detected Node.js " + NodeVersion + ". Setup requires version 24 or newer.");
        else if (NpmVersion == null) issues.Add("Working npm was not found alongside the detected Node.js installation.");
        if (GitVersion == null) issues.Add(Git == null ? "Git was not found." : "The detected Git executable did not report a version.");
        if (!FreeBytes.HasValue && Error == null) issues.Add("Setup could not determine available disk space.");
        else if (FreeBytes < RequiredSpace) issues.Add("Setup requires 256 MiB of free disk space. Available: " +
          (FreeBytes.Value / (1024d * 1024)).ToString("0.0") + " MiB.");
        return issues.Count == 0 ? null : String.Join(" ", issues);
      }
    }

    internal static Requirements Inspect(SetupPaths paths, IEnumerable<string> search = null) {
      var result = new Requirements();
      var os = Environment.OSVersion.Version;
      var architecture = NativeArchitecture();
      result.Windows = "Windows " + (os.Build >= 22000 ? "11" : os.Major.ToString()) + " · Build " + os.Build;
      result.Architecture = architecture;
      result.Supported = os.Major == 10 && os.Build >= 22000 && (architecture == "x64" || architecture == "Arm64");
      try {
        SecurePaths.CheckExistingPath(paths.Root);
        SecurePaths.CheckExistingPath(paths.Staging);
        result.FreeBytes = new DriveInfo(Path.GetPathRoot(paths.Root)).AvailableFreeSpace;
        result.ClaudeConfig = ConfigPath("CLAUDE_CONFIG_DIR");
        result.CodexConfig = ConfigPath("CODEX_HOME");
        result.StateConfig = ConfigPath("MODELMESH_HOME");
      } catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is ArgumentException) {
        result.Error = error.Message;
      }

      var folders = search ?? ToolFolders(paths);
      var usable = folders.Where(SecurePaths.LocalAbsolute).Select(folder => Path.GetFullPath(folder))
        .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
      foreach (var directory in usable) {
        var node = Path.Combine(directory, "node.exe");
        if (!File.Exists(node)) continue;
        var version = Probe(node, new[] { "--version" }, paths, null);
        if (!Regex.IsMatch(version ?? "", @"^v\d+\.\d+\.\d+")) continue;
        if (result.NodeVersion == null) result.NodeVersion = version;
        if (!Int32.TryParse(version.Split('.')[0].TrimStart('v'), out int major) || major < 24) continue;
        result.Node = node;
        result.NodeVersion = version;
        result.Npm = Path.Combine(directory, "node_modules", "npm", "bin", "npm-cli.js");
        if (File.Exists(result.Npm)) {
          var npm = Probe(node, new[] { result.Npm, "--version" }, paths, null);
          if (Regex.IsMatch(npm ?? "", @"^\d+\.\d+\.\d+")) { result.NpmVersion = npm; break; }
        }
      }
      result.Git = Find(usable, "git.exe");
      if (result.Git != null) {
        var git = Probe(result.Git, new[] { "--version" }, paths, null);
        if (git != null && git.StartsWith("git version ", StringComparison.Ordinal)) result.GitVersion = git.Substring(12);
      }
      result.Codex = Find(usable, "codex.exe") ?? Find(usable, "codex.cmd");
      result.Claude = Find(usable, "claude.exe") ?? Find(usable, "claude.cmd");
      return result;
    }

    private static string ConfigPath(string name) {
      var folder = Environment.GetEnvironmentVariable(name);
      if (String.IsNullOrEmpty(folder)) return null;
      if (!SecurePaths.LocalAbsolute(folder)) throw new IOException("Use a local absolute path for " + name + ".");
      SecurePaths.CheckExistingPath(folder);
      return Path.GetFullPath(folder);
    }

    private static IEnumerable<string> ToolFolders(SetupPaths paths) {
      var localPrograms = Path.Combine(paths.Local, "Programs");
      var programs = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
      return (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Select(part => part.Trim().Trim('"')).Concat(new [] {
        Path.Combine(programs, "nodejs"), Path.Combine(localPrograms, "nodejs"),
        Path.Combine(programs, "Git", "cmd"), Path.Combine(localPrograms, "Git", "cmd"),
        Path.Combine(paths.Roaming, "npm"), Path.Combine(paths.Profile, ".local", "bin"),
        Path.Combine(paths.Local, "Microsoft", "WinGet", "Links"),
        Path.Combine(paths.Local, "Microsoft", "WinGet", "Packages", "Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe")
      });
    }

    private static string Find(IEnumerable<string> folders, string name) {
      return folders.Select(folder => Path.Combine(folder, name)).FirstOrDefault(File.Exists);
    }

    private static string Probe(string executable, string[] args, SetupPaths paths, string npm) {
      try {
        var output = Processes.Run(executable, args, paths, Environment.SystemDirectory, null, npm, null, 8000);
        return output.Trim();
      } catch (Exception error) when (error is IOException || error is InvalidOperationException || error is System.ComponentModel.Win32Exception || error is TimeoutException) {
        return null;
      }
    }

    [DllImport("kernel32.dll")] private static extern void GetNativeSystemInfo(out SystemInfo info);
    [StructLayout(LayoutKind.Sequential)] private struct SystemInfo {
      internal ushort Architecture, Reserved;
      internal uint PageSize;
      internal IntPtr MinAddress, MaxAddress, ActiveProcessorMask;
      internal uint NumberOfProcessors, ProcessorType, AllocationGranularity;
      internal ushort ProcessorLevel, ProcessorRevision;
    }
    private static string NativeArchitecture() {
      GetNativeSystemInfo(out var info);
      switch (info.Architecture) {
        case 9: return "x64";
        case 12: return "Arm64";
        case 0: return "x86";
        default: return "Unknown architecture";
      }
    }
  }

  internal static class Processes {
    internal static string Run(string executable, IEnumerable<string> args, SetupPaths paths, string cwd, string work,
      string npm, Requirements requirements, int timeout = -1) {
      using (var child = Process.Start(Create(executable, args, paths, cwd, work, npm, requirements))) {
        var output = child.StandardOutput.ReadToEndAsync();
        var error = child.StandardError.ReadToEndAsync();
        if (!child.WaitForExit(timeout)) {
          child.Kill();
          throw new TimeoutException("The prerequisite did not respond.");
        }
        var stdout = output.GetAwaiter().GetResult();
        var stderr = error.GetAwaiter().GetResult();
        if (child.ExitCode != 0) throw new IOException(String.IsNullOrWhiteSpace(stderr) ? "Installer exited with code " + child.ExitCode : stderr.Trim());
        return stdout;
      }
    }

    internal static ProcessStartInfo Create(string executable, IEnumerable<string> args, SetupPaths paths,
      string cwd, string work, string npm, Requirements requirements) {
      if (!SecurePaths.LocalAbsolute(executable)) throw new IOException("A trusted executable needs an absolute local path.");
      var start = new ProcessStartInfo(executable, String.Join(" ", args.Select(Quote))) {
        UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = cwd,
        RedirectStandardOutput = true, RedirectStandardError = true,
        StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
      };
      var env = start.EnvironmentVariables;
      env.Clear();
      env["SystemRoot"] = Path.GetDirectoryName(Environment.SystemDirectory);
      env["WINDIR"] = env["SystemRoot"];
      env["SystemDrive"] = Path.GetPathRoot(env["SystemRoot"]).TrimEnd('\\');
      env["ComSpec"] = Path.Combine(Environment.SystemDirectory, "cmd.exe");
      env["PATH"] = Environment.SystemDirectory + (requirements?.Git == null ? "" : ";" + Path.GetDirectoryName(requirements.Git));
      env["PATHEXT"] = ".COM;.EXE;.BAT;.CMD";
      env["USERPROFILE"] = paths.Profile;
      env["HOME"] = paths.Profile;
      env["LOCALAPPDATA"] = paths.Local;
      env["APPDATA"] = paths.Roaming;
      if (requirements?.ClaudeConfig != null) env["CLAUDE_CONFIG_DIR"] = requirements.ClaudeConfig;
      if (requirements?.CodexConfig != null) env["CODEX_HOME"] = requirements.CodexConfig;
      if (requirements?.StateConfig != null) env["MODELMESH_HOME"] = requirements.StateConfig;
      if (npm != null) env["npm_execpath"] = npm;
      if (work != null) {
        env["TEMP"] = work;
        env["TMP"] = work;
        env["npm_config_cache"] = Path.Combine(work, "npm-cache");
        env["npm_config_userconfig"] = Path.Combine(work, "empty.npmrc");
        env["npm_config_globalconfig"] = Path.Combine(work, "empty-global.npmrc");
        env["npm_config_offline"] = "true";
        env["npm_config_ignore_scripts"] = "true";
        env["npm_config_update_notifier"] = "false";
      }
      return start;
    }

    internal static string Quote(string value) {
      // CommandLineToArgvW quoting, with no intermediate shell.
      return "\"" + Regex.Replace(value, "(\\\\*)(\"|$)", match =>
        new String('\\', match.Groups[1].Length * 2 + (match.Groups[2].Length == 0 ? 0 : 1)) + match.Groups[2].Value) + "\"";
    }
  }
}
