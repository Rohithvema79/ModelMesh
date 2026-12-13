using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace ModelMeshSetup {
  internal sealed class Existing {
    internal string Current, Previous, Version, Scope;
    internal string[] Skills = new string[0];
    internal bool Installed { get { return Current != null; } }

    internal static Existing Read(SetupPaths paths) {
      SecurePaths.CheckExistingPath(paths.Root);
      var file = Path.Combine(paths.Root, "installation.json");
      if (!File.Exists(file)) return new Existing();
      SecurePaths.CheckExistingPath(file);
      if (new FileInfo(file).Length > 256000) throw new IOException("Setup cannot read the existing ModelMesh installation record.");
      var values = Installer.Json(File.ReadAllText(file));
      if (!Equals(values["billing"], "subscription-only") || !Equals(values["protocol"], ReleaseData.Protocol))
        throw new IOException("The existing installation record is incompatible with ModelMesh Setup.");
      var current = values["current"] as string;
      var previous = values["previous"] as string;
      foreach (var hash in new[] { current, previous })
        if (hash != null && !Regex.IsMatch(hash, "^[a-f0-9]{64}$")) throw new IOException("Invalid ModelMesh version slot.");
      var version = "";
      if (current != null) {
        var package = Path.Combine(paths.Root, "versions", current, "node_modules", "modelmesh", "package.json");
        SecurePaths.CheckExistingPath(package);
        if (File.Exists(package) && new FileInfo(package).Length <= 256000)
          version = Installer.Json(File.ReadAllText(package))["version"] as string;
      }
      var skills = Installer.Items(values["skills"]).OfType<string>().ToArray();
      if (skills.Any(provider => provider != "codex" && provider != "claude")) throw new IOException("Invalid provider in the installation record.");
      return new Existing { Current = current, Previous = previous, Scope = values["scope"] as string, Version = version, Skills = skills };
    }
  }

  internal sealed class SetupResult {
    internal bool Succeeded, Cancelled;
    internal string Message, Evidence, Documentation, Details;
  }

  internal sealed class Installer {
    private readonly SetupPaths paths;
    private readonly Requirements tools;
    private readonly bool register;
    internal Installer(SetupPaths paths, Requirements tools, bool register) {
      this.paths = paths; this.tools = tools; this.register = register;
    }

    internal OwnershipReport InspectOwnership() {
      var work = SecurePaths.PrivateDirectory(paths.Staging);
      try {
        var package = Extract(work, CancellationToken.None);
        return OwnershipReport.Parse(Invoke(package, work, "inspect", null));
      } finally { Cleanup(work); }
    }

    internal SetupResult Apply(string action, string provider, string reviewedCurrent, CancellationToken cancellation,
      Action<string> progress, Action committing, string migrationToken = null) {
      string work = null, log = null, package = null;
      string backup = null;
      var documentation = "";
      var advanced = false;
      var migrationCommitted = false;
      Existing before = null;
      try {
        if (tools.Blocker != null) throw new IOException(tools.Blocker);
        before = Existing.Read(paths);
        if (before.Current != reviewedCurrent) throw new IOException("The installation changed while Setup was open. Restart Setup to review the current state.");
        if (before.Installed && before.Scope != (paths.Project == null ? "user" : "project"))
          throw new IOException("This installation uses a different skill scope. Use its original installation tools for maintenance.");
        if (before.Installed && before.Current != ReleaseData.RuntimeHash && action == "update" &&
            !IsNewer(ReleaseData.Version, before.Version))
          throw new IOException("This Setup package is older than the installed version, or its order could not be verified. Use the matching Setup or the saved rollback operation.");
        work = SecurePaths.PrivateDirectory(paths.Staging);
        log = Path.Combine(work, "setup.log");
        File.WriteAllText(Path.Combine(work, "empty.npmrc"), "");
        File.WriteAllText(Path.Combine(work, "empty-global.npmrc"), "");
        Say("Verifying package integrity");
        using (var archive = Package.Embedded()) {
          Package.Validate(archive);
          cancellation.ThrowIfCancellationRequested();
          Say("Extracting bundled files");
          package = Path.Combine(work, "release");
          SecurePaths.EnsureDirectory(package);
          Package.Extract(archive, package, cancellation);
        }
        documentation = File.ReadAllText(Path.Combine(package, "documentation", "INSTALL.md"));
        cancellation.ThrowIfCancellationRequested();
        committing();
        cancellation.ThrowIfCancellationRequested();
        if (migrationToken != null) {
          backup = SecurePaths.PrivateDirectory(Path.Combine(paths.Staging, "Migration backups"));
          Say("Backing up verified skills and configuration before migration");
        }
        advanced = true;
        var changing = action == "uninstall" ? "Removing the shared runtime and managed skills"
          : action == "rollback" ? "Reactivating the previous runtime and restoring its managed skills"
          : "Installing the shared runtime and selected skills";
        Say(changing);
        var output = Invoke(package, work, action, provider, migrationToken, backup);
        migrationCommitted = migrationToken != null;
        var applied = Json(output);
        Say("Verifying compatibility and shared runtime discovery");
        var diagnostics = Invoke(package, work, "status", null);
        var status = Json(diagnostics);
        var version = "";
        if (action == "uninstall") {
          if (!Equals(status["installed"], false)) throw new IOException("Setup could not verify the uninstall.");
          if (register) InstalledApps.Remove(paths, tools);
        } else {
          var runtime = (Dictionary<string, object>)status["runtime"];
          version = (string)runtime["version"];
          if (!Equals(runtime["billing"], "subscription-only") || !Equals(runtime["protocol"], ReleaseData.Protocol) ||
              (!Equals(version, ReleaseData.Version) && action != "rollback"))
            throw new IOException("Runtime subscription policy, protocol or version verification failed.");
          if (!String.Equals(status["launcher"] as string, Path.Combine(paths.Root, "modelmesh.mjs"), StringComparison.OrdinalIgnoreCase))
            throw new IOException("The runtime launcher points outside the selected installation.");
          var skills = Items(status["skills"]).Cast<Dictionary<string, object>>().ToArray();
          var actual = skills.Select(skill => skill["provider"] as string).ToArray();
          var expected = before.Skills.Concat(provider == "both" ? new [] { "codex", "claude" } :
            provider == null ? new string[0] : new [] { provider }).Distinct().ToArray();
          if (!expected.All(actual.Contains) || skills.Any(skill => !Equals(skill["upToDate"], true)))
            throw new IOException("A selected skill could not find its managed runtime.");
          Say("Managed skill receipts and runtime discovery verified");
          if (register) InstalledApps.Put(paths, version);
        }
        Say("Installation diagnostics complete");
        var details = File.ReadAllText(log) + Environment.NewLine +
          "Account authentication, subscription eligibility, and automatic execution were not checked." + Environment.NewLine +
          (action == "uninstall" ? "Managed installation removed. Project history and provider settings remain in place." :
            "Verified a subscription-only runtime (" + version + ") and its managed skill receipts.");
        if (migrationCommitted) details += Environment.NewLine + "Migration backup: " + backup;
        var message = action == "uninstall" ? "ModelMesh was removed." :
          action == "rollback" ? "ModelMesh " + version + " was restored." :
          migrationCommitted ? "ModelMesh migration completed." : "ModelMesh " + version + " is ready.";
        if (!Equals(applied["installed"], action != "uninstall")) throw new IOException("The offline installer returned an unexpected result.");
        return new SetupResult { Succeeded = true, Message = message, Documentation = documentation, Details = details };
      } catch (OperationCanceledException) {
        return new SetupResult { Cancelled = true, Message = "Setup was cancelled before changes were applied." };
      } catch (Exception error) {
        if (migrationCommitted) return new SetupResult { Succeeded = true, Message = "ModelMesh migration completed.",
          Documentation = documentation, Details = "The installer verified and committed migration. A follow-up check needs attention: "
          + error.Message + Environment.NewLine + "Migration backup: " + backup };
        var recovery = advanced ? Recover(error) : "";
        if (backup != null && Directory.EnumerateFileSystemEntries(backup).Any())
          recovery += Environment.NewLine + "Migration backup: " + backup;
        if (log != null) {
          File.AppendAllText(log, error.Message + Environment.NewLine + recovery + Environment.NewLine);
        }
        var evidence = log;
        if (log != null) {
          try {
            evidence = work + "-failure.log";
            File.Move(log, evidence);
          } catch (IOException) { evidence = log; work = null; }
        }
        return new SetupResult { Message = "ModelMesh setup did not finish.", Evidence = evidence, Documentation = documentation,
          Details = String.Join(Environment.NewLine + Environment.NewLine, new[] { error.Message, recovery,
            "Close active ModelMesh sessions, resolve the reported issue, and reopen Setup. Use Repair for the same version or Roll back if a previous version is available." }.Where(text => text.Length > 0)) };
      } finally {
        if (work != null) Cleanup(work);
        if (backup != null) {
          try { if (!Directory.EnumerateFileSystemEntries(backup).Any()) Directory.Delete(backup); }
          catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
      }

      void Say(string text) {
        File.AppendAllText(log, text + Environment.NewLine);
        progress(text);
      }

      string Recover(Exception original) {
        if (action != "update" || before?.Current == null || package == null) return "";
        try {
          var after = Existing.Read(paths);
          if (after.Current == before.Current) return "The previously active runtime was preserved.";
          if (after.Current != ReleaseData.RuntimeHash || after.Previous != before.Current) return "The installation changed again. Review the saved log before taking action.";
          Say("Restoring the previously active runtime");
          Invoke(package, work, "rollback", null);
          if (Existing.Read(paths).Current != before.Current) throw new IOException("Rollback did not restore the expected runtime slot.");
          return "The previous runtime was restored.";
        } catch (Exception rollback) {
          return "Automatic rollback needs attention: " + rollback.Message + Environment.NewLine + "Original failure: " + original.Message;
        }
      }
    }

    private string Extract(string work, CancellationToken cancellation) {
      var package = Path.Combine(work, "release");
      using (var archive = Package.Embedded()) {
        Package.Validate(archive);
        SecurePaths.EnsureDirectory(package);
        Package.Extract(archive, package, cancellation);
      }
      return package;
    }

    private void Cleanup(string work) {
      try {
        SecurePaths.CheckExistingPath(work);
        // Node handles Windows long paths in the npm cache without following directory links.
        Processes.Run(tools.Node, new[] { "-e", "require('node:fs').rmSync(process.argv[1],{recursive:true,force:true,maxRetries:3})", work },
          paths, paths.Staging, null, null, null);
      } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    private string Invoke(string package, string work, string action, string provider, string migrationToken = null, string backup = null) {
      var args = new List<string> { Path.Combine(package, ReleaseData.Installer.Replace('/', Path.DirectorySeparatorChar)),
        action, "--root", paths.Root, "--release", package };
      if (action == "inspect" && paths.Project != null) args.AddRange(new[] { "--project", paths.Project });
      if (action != "status" && action != "inspect") {
        if (paths.Project != null) args.AddRange(new[] { "--project", paths.Project });
        else args.Add("--approve-user");
        if (provider != null) args.AddRange(new[] { "--provider", provider });
        if (migrationToken != null) args.AddRange(new[] { "--migration-token", migrationToken, "--migration-backup", backup });
      }
      return Processes.Run(tools.Node, args, paths, paths.Project ?? package, work, tools.Npm, tools);
    }

    internal static Dictionary<string, object> Json(string content) {
      return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(content)
        ?? throw new IOException("ModelMesh did not return a readable installation record.");
    }
    internal static IEnumerable<object> Items(object value) { return ((IEnumerable)value).Cast<object>(); }

    internal static bool IsNewer(string offered, string installed) {
      var lhs = offered.Split(new[] { '-' }, 2);
      var rhs = (installed ?? "").Split(new[] { '-' }, 2);
      if (!Version.TryParse(lhs[0], out Version candidate) || !Version.TryParse(rhs[0], out Version current)) return false;
      if (candidate != current) return candidate > current;
      if (lhs.Length == 1) return rhs.Length > 1;
      if (rhs.Length == 1) return false;
      var left = lhs[1].Split('.');
      var right = rhs[1].Split('.');
      for (var index = 0; index < Math.Min(left.Length, right.Length); index++) {
        if (left[index] == right[index]) continue;
        var l = Int64.TryParse(left[index], out long a);
        var r = Int64.TryParse(right[index], out long b);
        return l && r ? a > b : l != r ? r : String.CompareOrdinal(left[index], right[index]) > 0;
      }
      return left.Length > right.Length;
    }
  }

  internal static class InstalledApps {
    private const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\ModelMesh";
    internal static void Put(SetupPaths paths, string version) {
      var destination = Manager(paths);
      SecurePaths.EnsureDirectory(Path.GetDirectoryName(destination));
      SecurePaths.CheckExistingPath(destination);
      var source = System.Reflection.Assembly.GetExecutingAssembly().Location;
      if (!String.Equals(source, destination, StringComparison.OrdinalIgnoreCase)) {
        var pending = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try {
          File.Copy(source, pending, false);
          if (File.Exists(destination)) File.Replace(pending, destination, null);
          else File.Move(pending, destination);
        } finally { if (File.Exists(pending)) File.Delete(pending); }
      }
      using (var uninstall = Registry.CurrentUser.CreateSubKey(Key)) {
        uninstall.SetValue("DisplayName", "ModelMesh");
        uninstall.SetValue("Publisher", "ModelMesh");
        uninstall.SetValue("DisplayVersion", version);
        uninstall.SetValue("InstallLocation", paths.Root);
        uninstall.SetValue("DisplayIcon", destination);
        uninstall.SetValue("UninstallString", Processes.Quote(destination) + " --uninstall");
        uninstall.SetValue("ModifyPath", Processes.Quote(destination));
      }
    }

    internal static void Remove(SetupPaths paths, Requirements requirements) {
      var destination = Manager(paths);
      SecurePaths.CheckExistingPath(destination);
      Registry.CurrentUser.DeleteSubKey(Key, false);
      if (!File.Exists(destination)) return;
      var source = System.Reflection.Assembly.GetExecutingAssembly().Location;
      if (!String.Equals(source, destination, StringComparison.OrdinalIgnoreCase)) { File.Delete(destination); return; }
      string checksum;
      using (var manager = File.OpenRead(destination)) checksum = Package.Hash(manager);
      // The registered manager is locked until this wizard exits. Delete only the same verified file.
      const string cleanup = "const fs=require('node:fs'),c=require('node:crypto');const [f,h]=process.argv.slice(1);let i=0;function clean(){try{if(c.createHash('sha256').update(fs.readFileSync(f)).digest('hex')===h)fs.unlinkSync(f)}catch(e){if((e.code==='EPERM'||e.code==='EBUSY'||e.code==='EACCES')&&i++<180)setTimeout(clean,1000)}}clean()";
      var start = Processes.Create(requirements.Node, new[] { "--input-type=commonjs", "-e", cleanup, destination, checksum },
        paths, paths.Root, null, null, null);
      start.RedirectStandardOutput = false;
      start.RedirectStandardError = false;
      start.StandardOutputEncoding = null;
      start.StandardErrorEncoding = null;
      using (Process.Start(start)) { }
    }

    private static string Manager(SetupPaths paths) { return Path.Combine(paths.Root, "Setup", "ModelMesh-Setup.exe"); }
  }
}
