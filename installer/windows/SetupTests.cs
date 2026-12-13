using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace ModelMeshSetup {
  internal static class SetupTests {
    [STAThread] private static int Main(string[] args) {
      try {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Length == 2 && args[0] == "ownership") {
          SetupOwnershipTests.Run(args[1]);
          return 0;
        }
        if (args.Length == 3 && (args[0] == "artifact-ui" || args[0] == "reproduce-review")) {
          SetupUiTests.Run(args[1], args[2], args[0] == "reproduce-review");
          return 0;
        }
        if (args.Length == 3 && args[0] == "maintenance") {
          Maintenance(args[1], args[2]);
          return 0;
        }
        var images = Path.GetFullPath(args[0]);
        var sandbox = SecurePaths.PrivateDirectory(Path.GetTempPath().TrimEnd(Path.DirectorySeparatorChar));
        Verify(images, sandbox, args.Length > 1 ? args[1] : null);
        var paths = Layout(sandbox);
        SecurePaths.CheckExistingPath(sandbox);
        var node = Requirements.Inspect(paths).Node;
        Processes.Run(node, new[] { "-e", "require('node:fs').rmSync(process.argv[1],{recursive:true,force:true,maxRetries:3})", sandbox },
          paths, Path.GetDirectoryName(sandbox), null, null, null);
        return 0;
      } catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }

    private static SetupPaths Layout(string sandbox) {
      var profile = Path.Combine(sandbox, "profile é");
      var local = Path.Combine(profile, "AppData", "Local");
      var roaming = Path.Combine(profile, "AppData", "Roaming");
      SecurePaths.EnsureDirectory(local);
      SecurePaths.EnsureDirectory(roaming);
      return new SetupPaths(local, roaming, profile);
    }

    private static void Verify(string images, string sandbox, string upgraded) {
      var paths = Layout(sandbox);
      var config = Path.Combine(paths.Profile, "Claude config é");
      var priorConfig = Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR");
      var priorNode = Environment.GetEnvironmentVariable("NODE_OPTIONS");
      Environment.SetEnvironmentVariable("CLAUDE_CONFIG_DIR", config);
      Environment.SetEnvironmentVariable("NODE_OPTIONS", "--require=C:\\modelmesh-test-must-not-load.js");
      try {
        SecurePaths.EnsureDirectory(config);
        AddVersionProbe(paths, "codex", "@openai/codex/bin/codex.js");
        AddVersionProbe(paths, "claude", "@anthropic-ai/claude-code/cli.js");
        var settings = Path.Combine(config, "settings.json");
        const string userConfig = "{\"statusLine\":{\"type\":\"command\",\"command\":\"existing setting\"}}\n";
        File.WriteAllText(settings, userConfig);
        var tools = Requirements.Inspect(paths);
        Check(tools.Ready, "real Node/npm/Git/disk prerequisite detection");
        var missing = Requirements.Inspect(paths, new string[0]);
        Check(!missing.Ready && missing.Node == null && missing.GitVersion == null, "missing prerequisites fail closed");

        using (var archive = Package.Embedded()) {
          Package.Validate(archive);
          var bytes = new byte[archive.Length];
          archive.CopyTo(new MemoryStream(bytes, true));
          bytes[bytes.Length / 2] ^= 0x40;
          ExpectInvalid(() => Package.Validate(new MemoryStream(bytes)));
        }
        ExpectInvalid(() => Package.Extract(BadArchive(), sandbox, CancellationToken.None));
        Check(!File.Exists(Path.Combine(Path.GetDirectoryName(sandbox), "escape")), "archive traversal rejected");
        var engine = new Installer(paths, tools, false);
        using (var cancelled = new CancellationTokenSource()) {
          var result = engine.Apply("install", "codex", null, cancelled.Token, stage => {
            if (stage == "Extracting bundled files") cancelled.Cancel();
          }, () => throw new InvalidOperationException("Cancellation committed"));
          Check(result.Cancelled && !File.Exists(Path.Combine(paths.Root, "installation.json")), "cancellation before writes");
        }

        Directory.CreateDirectory(images);
        using (var wizard = new Wizard(paths, false, () => missing, false)) {
          wizard.Show(); Click(wizard, "Next");
          WaitFor(() => wizard.Controls.Find("Rescan", true).Length == 1);
          Check(!Find<Button>(wizard, "Next").Enabled, "wizard blocks missing prerequisites");
          Check(Find<Label>(wizard, "BlockedReason").Text.Contains("Node.js 24 or newer was not found.") &&
            Find<Label>(wizard, "BlockedReason").Text.Contains("Git was not found."), "missing prerequisites show exact blockers");
          Capture(wizard, images, "requirements-missing");
          Click(wizard, "Cancel");
        }

        using (var wizard = new Wizard(paths, false, () => tools, false)) {
          wizard.Show(); Capture(wizard, images, "welcome");
          Click(wizard, "Next"); WaitFor(() => Find<Button>(wizard, "Next").Enabled);
          Capture(wizard, images, "requirements");
          Click(wizard, "Next");
          Find<CheckBox>(wizard, "codex").Checked = true;
          Find<CheckBox>(wizard, "claude").Checked = false;
          Capture(wizard, images, "agents");
          Click(wizard, "Next");
          Check(!Find<Button>(wizard, "Next").Enabled, "consent required");
          Find<CheckBox>(wizard, "Consent").Checked = true;
          Capture(wizard, images, "review");
          Click(wizard, "Next");
          WaitFor(() => wizard.Controls.Find("Stages", true).Length == 1 && Find<ListBox>(wizard, "Stages").Items.Count >= 3);
          Capture(wizard, images, "progress");
          WaitFor(() => Find<Button>(wizard, "Next").Text == "Finish", 200000);
          Capture(wizard, images, "complete");
          var output = Find<FlowLayoutPanel>(wizard, "PageContent").Controls.Cast<Control>().Select(item => item.Text);
          Check(Find<Label>(wizard, "WizardStep").Text.Contains("Finish") && Existing.Read(paths).Skills.SequenceEqual(new[] {"codex"}),
            "fresh Codex setup and wizard completion: " + String.Join(" | ", output));
          Click(wizard, "Next");
        }

        var prior = Existing.Read(paths);
        Success(engine, "install", "claude", prior.Current);
        Check(Existing.Read(paths).Skills.OrderBy(value => value).SequenceEqual(new[] {"claude", "codex"}), "Claude added to the shared runtime");
        Check(Existing.Read(paths).Current == prior.Current, "shared runtime reused");
        Success(engine, "install", "both", prior.Current);
        var claudeSkill = Path.Combine(config, "skills", "modelmesh-delegate", "SKILL.md");
        var original = File.ReadAllText(claudeSkill);
        File.AppendAllText(claudeSkill, "\nUser edit\n");
        var failure = engine.Apply("install", "both", prior.Current, CancellationToken.None, stage => {}, () => {});
        Check(!failure.Succeeded && File.Exists(failure.Evidence) && File.ReadAllText(claudeSkill).EndsWith("User edit\n"),
          "installer failure preserves edited configuration and a recovery log");
        File.WriteAllText(claudeSkill, original);
        Success(engine, "repair", null, prior.Current);
        if (upgraded != null) {
          var info = Processes.Create(upgraded, new [] {"maintenance", sandbox, prior.Current}, paths, sandbox, null, null, tools);
          info.EnvironmentVariables["CLAUDE_CONFIG_DIR"] = config;
          info.EnvironmentVariables["PATH"] = Path.GetDirectoryName(tools.Node) + ";" + info.EnvironmentVariables["PATH"];
          using (var process = System.Diagnostics.Process.Start(info)) {
            var stdout = process.StandardOutput.ReadToEndAsync();
            var stderr = process.StandardError.ReadToEndAsync();
            Check(process.WaitForExit(240000), "upgrade tests completed");
            Console.Write(stdout.GetAwaiter().GetResult());
            if (process.ExitCode != 0) throw new Exception(stderr.GetAwaiter().GetResult());
          }
        }
        Success(engine, "uninstall", null, prior.Current);
        Check(!Existing.Read(paths).Installed && !File.Exists(claudeSkill) && File.ReadAllText(settings) == userConfig,
          "uninstall preserves unrelated provider configuration");
        Success(engine, "install", "both", null);
        Check(Existing.Read(paths).Skills.Length == 2, "fresh installation with both skills");
        Success(engine, "uninstall", null, Existing.Read(paths).Current);
        var calls = File.ReadAllLines(Path.Combine(paths.Profile, "provider-invocations.log"));
        Check(calls.Contains("codex --version") && calls.Contains("claude --version") &&
          calls.All(line => line == "codex --version" || line == "claude --version"), "installer ran version probes only, with no auth or model commands");
        Check(!Directory.EnumerateDirectories(paths.Staging).Any(), "successful and failed operations cleaned their staging folders");
      } finally {
        Environment.SetEnvironmentVariable("CLAUDE_CONFIG_DIR", priorConfig);
        Environment.SetEnvironmentVariable("NODE_OPTIONS", priorNode);
      }
    }

    private static void AddVersionProbe(SetupPaths paths, string provider, string entry) {
      var folder = Path.Combine(paths.Roaming, "npm");
      var file = Path.Combine(folder, "node_modules", entry.Replace('/', Path.DirectorySeparatorChar));
      SecurePaths.EnsureDirectory(Path.GetDirectoryName(file));
      File.WriteAllText(Path.Combine(folder, provider + ".cmd"), "rem Fixture shim, resolved to JavaScript without a shell.");
      File.WriteAllText(file,
        "const fs=require('node:fs'),path=require('node:path');" +
        "fs.appendFileSync(path.join(process.env.USERPROFILE,'provider-invocations.log'),'" + provider + " '+process.argv.slice(2).join(' ')+'\\n');" +
        "if(process.argv.length!==3||process.argv[2]!=='--version')process.exit(9);console.log('fixture 1.2.3');");
    }

    private static void Maintenance(string sandbox, string starting) {
      var paths = Layout(sandbox);
      var tools = Requirements.Inspect(paths);
      var engine = new Installer(paths, tools, false);
      Check(Installer.IsNewer(ReleaseData.Version, Existing.Read(paths).Version), "upgrade version comparison");
      var failed = engine.Apply("update", "both", starting, CancellationToken.None, stage => {
        if (stage == "Managed skill receipts and runtime discovery verified") throw new IOException("Fixture failure after runtime activation.");
      }, () => {});
      Check(!failed.Succeeded && Existing.Read(paths).Current == starting && failed.Details.Contains("previous runtime was restored"),
        "post-activation upgrade failure restores previous runtime");
      Success(engine, "update", "both", starting);
      Check(Existing.Read(paths).Previous == starting, "previous version retained during upgrade");
      Success(engine, "rollback", null, ReleaseData.RuntimeHash);
      Check(Existing.Read(paths).Current == starting, "rollback restored original runtime");
    }

    private static void Success(Installer engine, string action, string provider, string current) {
      var stages = new List<string>();
      var result = engine.Apply(action, provider, current, CancellationToken.None, stages.Add, () => {});
      Check(result.Succeeded, action + " " + provider + " · " + result.Details);
      Check(stages.First() == "Verifying package integrity" && stages.Last() == "Installation diagnostics complete", "verified installation stages for " + action);
    }
    private static T Find<T>(Wizard wizard, string name) where T : Control {
      return (T)wizard.Controls.Find(name, true).Single();
    }
    private static void Click(Wizard wizard, string name) { Find<Button>(wizard, name).PerformClick(); Application.DoEvents(); }
    private static void WaitFor(Func<bool> condition, int timeout = 16000) {
      var limit = DateTime.UtcNow.AddMilliseconds(timeout);
      while (!condition()) {
        Application.DoEvents(); Thread.Sleep(20);
        if (DateTime.UtcNow >= limit) throw new TimeoutException("The wizard did not reach the expected state.");
      }
    }
    private static void Capture(Wizard wizard, string directory, string name) {
      Application.DoEvents();
      using (var bitmap = new Bitmap(wizard.Width, wizard.Height)) {
          wizard.DrawToBitmap(bitmap, new Rectangle(0, 0, wizard.Width, wizard.Height));
        bitmap.Save(Path.Combine(directory, name + ".png"), ImageFormat.Png);
      }
    }
    private static void Check(bool pass, string label) {
      if (!pass) throw new InvalidOperationException("Failed: " + label);
      Console.WriteLine("PASS " + label.Split('\n')[0]);
    }
    private static void ExpectInvalid(Action check) {
      try { check(); } catch (InvalidDataException) { return; }
      throw new Exception("Expected archive integrity rejection.");
    }
    private static MemoryStream BadArchive() {
      var result = new MemoryStream();
      var header = new byte[512];
      Encoding.ASCII.GetBytes("../escape").CopyTo(header, 0);
      Encoding.ASCII.GetBytes("00000000001").CopyTo(header, 124);
      for (var i = 148; i < 156; i++) header[i] = 32;
      header[156] = (byte)'0';
      Encoding.ASCII.GetBytes("ustar").CopyTo(header, 257);
      Encoding.ASCII.GetBytes(Convert.ToString(header.Sum(x => (int)x), 8).PadLeft(7, '0')).CopyTo(header, 148);
      using (var gzip = new GZipStream(result, CompressionMode.Compress, true)) gzip.Write(header, 0, header.Length);
      result.Position = 0;
      return result;
    }
  }
}
