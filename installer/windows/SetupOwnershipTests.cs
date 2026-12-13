using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace ModelMeshSetup {
  internal static class SetupOwnershipTests {
    internal static void Run(string screenshots) {
      var sandbox = SecurePaths.PrivateDirectory(Path.GetTempPath().TrimEnd(Path.DirectorySeparatorChar));
      var profile = Path.Combine(sandbox, "Migration test é");
      var paths = new SetupPaths(Path.Combine(profile, "Local"), Path.Combine(profile, "Roaming"), profile);
      Directory.CreateDirectory(paths.Local);
      Directory.CreateDirectory(paths.Roaming);
      var oldClaude = Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR");
      var oldCodex = Environment.GetEnvironmentVariable("CODEX_HOME");
      var oldState = Environment.GetEnvironmentVariable("MODELMESH_HOME");
      Environment.SetEnvironmentVariable("CLAUDE_CONFIG_DIR", Path.Combine(profile, ".claude"));
      Environment.SetEnvironmentVariable("CODEX_HOME", Path.Combine(profile, ".codex"));
      Environment.SetEnvironmentVariable("MODELMESH_HOME", Path.Combine(profile, "shared state"));
      var tools = Requirements.Inspect(paths);
      try {
        Check(tools.Ready, "migration fixture prerequisites available");
        Verify(paths, tools, screenshots);
      } finally {
        Environment.SetEnvironmentVariable("CLAUDE_CONFIG_DIR", oldClaude);
        Environment.SetEnvironmentVariable("CODEX_HOME", oldCodex);
        Environment.SetEnvironmentVariable("MODELMESH_HOME", oldState);
        SecurePaths.CheckExistingPath(sandbox);
        if (tools.Node != null) Processes.Run(tools.Node, new[] { "-e",
          "require('node:fs').rmSync(process.argv[1],{recursive:true,force:true,maxRetries:3})", sandbox },
          paths, Path.GetDirectoryName(sandbox), null, null, null);
      }
    }

    private static void Verify(SetupPaths paths, Requirements tools, string screenshots) {
      var engine = new Installer(paths, tools, false);
      var dev = Path.Combine(paths.Profile, "development runtime");
      var devEntry = Path.Combine(dev, "dist", "cli", "index.js");
      Directory.CreateDirectory(Path.GetDirectoryName(devEntry));
      File.Copy(Path.GetFullPath("dist/cli/index.js"), devEntry);
      File.Copy(Path.GetFullPath("package.json"), Path.Combine(dev, "package.json"));
      Write(Path.Combine(dev, ".modelmesh", "config.json"), "{\"mode\":\"development\"}");
      var codexFile = Path.Combine(paths.Profile, ".agents", "skills", "modelmesh-delegate", "SKILL.md");
      var claudeFile = Path.Combine(tools.ClaudeConfig, "skills", "modelmesh-delegate", "SKILL.md");
      var codexConfig = Path.Combine(tools.CodexConfig, "config.toml");
      var claudeConfig = Path.Combine(tools.ClaudeConfig, "settings.json");
      var history = Path.Combine(dev, ".modelmesh", "state", "history.sqlite");
      var performance = Path.Combine(tools.StateConfig, "performance", "history.json");
      Write(codexConfig, "fixture = true"); Write(claudeConfig, "{\"fixture\":true}");
      Write(Path.Combine(tools.StateConfig, "config.json"), "{\"fixture\":true}");
      Write(history, "previous history"); Write(performance, "previous performance");

      Write(codexFile, Legacy("codex", devEntry));
      Write(claudeFile, "Unrelated third-party skill.");
      var conflict = engine.InspectOwnership();
      Check(conflict.Skills.Single(item => item.Provider == "claude").Blocked, "unrelated skill is preflight-blocked");
      var blocked = Apply(engine, "install", "both", null, conflict.Token);
      Check(!blocked.Succeeded && blocked.Details.Contains(claudeFile) && !Directory.Exists(paths.Root) &&
        File.ReadAllText(claudeFile) == "Unrelated third-party skill.", "blocked install preserves unrelated skill and creates no runtime");

      Write(claudeFile, Legacy("claude", devEntry));
      var priorCodex = File.ReadAllBytes(codexFile);
      var priorClaude = File.ReadAllBytes(claudeFile);
      var report = engine.InspectOwnership();
      Check(report.Skills.All(item => item.Kind == "development" && item.Runtime == devEntry), "genuine Phase 5 skills are identified by owner and location");
      Check(!Apply(engine, "install", "both", null).Succeeded && !Directory.Exists(paths.Root), "migration needs explicit approval");
      Check(!Apply(engine, "install", "both", null, new string('0', 64)).Succeeded && !Directory.Exists(paths.Root),
        "stale ownership token cannot authorize migration");

      SetupResult failed;
      using (var locked = new FileStream(claudeFile, FileMode.Open, FileAccess.Read, FileShare.Read))
        failed = Apply(engine, "install", "both", null, report.Token);
      Check(!failed.Succeeded && File.ReadAllBytes(codexFile).SequenceEqual(priorCodex) &&
        File.ReadAllBytes(claudeFile).SequenceEqual(priorClaude) && !Directory.Exists(paths.Root),
        "a blocked second skill restores both originals and removes the partial runtime");
      Check(!Directory.EnumerateFiles(Path.GetDirectoryName(Path.GetDirectoryName(codexFile)), ".modelmesh-migration-*").Any(),
        "rollback removes temporarily parked skills");

      Directory.CreateDirectory(screenshots);
      using (var wizard = new Wizard(paths, false, () => tools, false)) {
        wizard.Show();
        var next = Control<Button>(wizard, "Next");
        next.PerformClick();
        WaitFor(() => next.Enabled);
        Capture(wizard, screenshots, "ownership-preflight");
        next.PerformClick();
        next.PerformClick();
        var consent = Control<CheckBox>(wizard, "Consent");
        Check(consent.Text.Contains("migration") && !consent.Checked && !next.Enabled, "wizard requires visible migration consent");
        Capture(wizard, screenshots, "migration-review");
        consent.Checked = true; next.PerformClick();
        WaitFor(() => next.Text == "Finish", 220000);
        Check(Existing.Read(paths).Installed && Existing.Read(paths).Skills.Length == 2, "graphical Phase 5 migration completed");
        next.PerformClick();
      }
      var local = engine.InspectOwnership();
      Check(local.Skills.All(item => item.Kind == "managed"), "migrated skills are owned by the new packaged launcher");
      var backups = Path.Combine(paths.Staging, "Migration backups");
      var copies = Directory.GetDirectories(backups);
      Check(copies.Any(copy => File.ReadAllBytes(Path.Combine(copy, "skills", "codex", "SKILL.md")).SequenceEqual(priorCodex)
        && File.ReadAllBytes(Path.Combine(copy, "skills", "claude", "SKILL.md")).SequenceEqual(priorClaude)
        && File.ReadAllText(Path.Combine(copy, "provider-config", "codex", "config.toml")) == File.ReadAllText(codexConfig)
        && File.ReadAllText(Path.Combine(copy, "provider-config", "claude", "settings.json")) == File.ReadAllText(claudeConfig)
        && File.Exists(Path.Combine(copy, "modelmesh-config", "codex-development-config.json"))
        && File.Exists(Path.Combine(copy, "modelmesh-config", "configured-state-config.json"))), "private migration backups contain original skills and configuration");
      Check(File.ReadAllText(history) == "previous history" && File.ReadAllText(performance) == "previous performance",
        "project history and performance data remain byte-for-byte intact");

      var other = new SetupPaths(Path.Combine(paths.Profile, "Second Local"), paths.Roaming, paths.Profile);
      Directory.CreateDirectory(other.Local);
      var separate = new Installer(other, Requirements.Inspect(other), false);
      var packaged = separate.InspectOwnership();
      Check(packaged.Skills.All(item => item.Kind == "packaged"), "existing compatible packaged owners are recognized");
      var transfer = Apply(separate, "install", "codex", null, packaged.Token);
      Check(transfer.Succeeded && Existing.Read(paths).Skills.SequenceEqual(new[] { "claude" }) &&
        Existing.Read(other).Skills.SequenceEqual(new[] { "codex" }), "packaged transfer atomically releases only the selected skill");
      Check(Apply(separate, "uninstall", null, Existing.Read(other).Current).Succeeded &&
        File.Exists(claudeFile) && !File.Exists(codexFile), "new owner uninstall leaves the previous owner's other skill intact");
      Check(Apply(engine, "uninstall", null, Existing.Read(paths).Current).Succeeded &&
        File.Exists(history) && File.Exists(performance), "uninstall preserves the development runtime data");
    }

    private static SetupResult Apply(Installer engine, string action, string provider, string current, string token = null) {
      return engine.Apply(action, provider, current, CancellationToken.None, stage => {}, () => {}, token);
    }
    private static string Legacy(string provider, string runtime) {
      var source = File.ReadAllText("installer/windows/fixtures/phase5-" + provider + ".md").Replace("\r\n", "\n").TrimEnd();
      var json = new JavaScriptSerializer();
      var body = source.Replace("## Shared runtime", "## Shared runtime\n\nThe installed ModelMesh CLI entry point is " +
        json.Serialize(runtime.Replace('\\', '/')) + ". Run it as an argument to Node.js from the project directory, quoting the path for the active shell. " +
        "Substitute that command wherever this skill says modelmesh. Use the same project directory for each call.");
      var receipt = json.Serialize(new { provider, version = "0.1.0", runtime, sourceHash = Hash(source), digest = Hash(body) });
      var encoded = Convert.ToBase64String(Encoding.UTF8.GetBytes(receipt)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
      return body + "\n<!-- ModelMesh installation " + encoded + " -->\n";
    }
    private static string Hash(string value) {
      using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-", "").ToLowerInvariant();
    }
    private static void Write(string path, string text) {
      Directory.CreateDirectory(Path.GetDirectoryName(path));
      File.WriteAllText(path, text);
    }
    private static T Control<T>(Form wizard, string name) where T : Control { return (T)wizard.Controls.Find(name, true).Single(); }
    private static void Capture(Form wizard, string directory, string name) {
      Application.DoEvents();
      using (var image = new Bitmap(wizard.Width, wizard.Height)) {
        wizard.DrawToBitmap(image, new Rectangle(0, 0, wizard.Width, wizard.Height));
        image.Save(Path.Combine(directory, name + ".png"), ImageFormat.Png);
      }
    }
    private static void WaitFor(Func<bool> check, int time = 24000) {
      var clock = System.Diagnostics.Stopwatch.StartNew();
      while (!check() && clock.ElapsedMilliseconds < time) { Application.DoEvents(); Thread.Sleep(20); }
      if (!check()) throw new TimeoutException("The migration wizard did not reach the expected state.");
    }
    private static void Check(bool passed, string label) {
      if (!passed) throw new InvalidOperationException("Failed: " + label);
      Console.WriteLine("PASS " + label);
    }
  }
}
