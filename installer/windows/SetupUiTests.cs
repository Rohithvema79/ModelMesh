using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace ModelMeshSetup {
  internal static class SetupUiTests {
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);

    internal static void Run(string executable, string screenshots, bool reproduce) {
      var sandbox = SecurePaths.PrivateDirectory(Path.GetTempPath().TrimEnd(Path.DirectorySeparatorChar));
      var profile = Path.Combine(sandbox, "Windows review fixture é");
      var local = Path.Combine(profile, "AppData", "Local");
      var roaming = Path.Combine(profile, "AppData", "Roaming");
      SecurePaths.EnsureDirectory(local);
      SecurePaths.EnsureDirectory(roaming);
      var paths = new SetupPaths(local, roaming, profile);
      var userClaudeConfig = Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR");
      Environment.SetEnvironmentVariable("CLAUDE_CONFIG_DIR", Path.Combine(profile, ".claude"));
      try {
        // Load the exact published executable. The real wizard and embedded package run
        // against an isolated profile, with Windows Installed Apps registration disabled.
        var release = Assembly.LoadFile(Path.GetFullPath(executable));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var fixture = Activator.CreateInstance(release.GetType("ModelMeshSetup.SetupPaths", true), flags,
          null, new object[] { local, roaming, profile, null }, null);
        using (var wizard = (Form)Activator.CreateInstance(release.GetType("ModelMeshSetup.Wizard", true), flags,
          null, new[] { fixture, (object)false, null, (object)false }, null)) {
          wizard.Size = wizard.MinimumSize;
          wizard.Show();
          Directory.CreateDirectory(screenshots);
          var next = Control<Button>(wizard, "Next");
          next.PerformClick();
          WaitFor(() => Step(wizard, 2) && next.Enabled, "real prerequisite scan");
          next.PerformClick();
          Control<CheckBox>(wizard, "codex").Checked = true;
          Control<CheckBox>(wizard, "claude").Checked = true;
          next.PerformClick();
          WaitFor(() => Step(wizard, 4), "arrive on Review");
          var consent = Control<CheckBox>(wizard, "Consent");
          var summary = Control<FlowLayoutPanel>(wizard, "PageContent");
          var consentBounds = consent.RectangleToScreen(consent.ClientRectangle);
          var summaryBounds = summary.RectangleToScreen(summary.ClientRectangle);
          var record = Path.Combine(paths.Root, "installation.json");
          Check(!next.Enabled && !consent.Checked, "unchecked consent blocks Install");

          if (reproduce) {
            Check(consent.Parent == summary && !summaryBounds.Contains(consentBounds),
              "old executable places consent outside the Review viewport");
            Capture(wizard, screenshots, "review-before");
            Click(next);
            Check(Step(wizard, 4) && !File.Exists(record), "old visible but disabled button leaves Review unchanged");
            return;
          }

          var blocker = Control<Label>(wizard, "BlockedReason");
          Check(consent.Parent != summary && wizard.RectangleToScreen(wizard.ClientRectangle).Contains(consentBounds) &&
            consentBounds.Top >= summaryBounds.Bottom && consentBounds.Bottom <= next.RectangleToScreen(next.ClientRectangle).Top,
            "consent fits above Install at the minimum window size without scrolling");
          Check(blocker.Visible && blocker.Text == "Approve the changes above to enable Install.",
            "Review displays the exact reason Install is disabled");
          Capture(wizard, screenshots, "review-consent-required");
          var disabledColor = next.BackColor;
          Click(next);
          Check(Step(wizard, 4) && !File.Exists(record), "click cannot bypass approval");

          Check(consent.Focused, "Review sets keyboard focus on consent");
          Key(consent, Keys.Enter);
          Check(Step(wizard, 4) && !next.Enabled, "Enter cannot bypass approval");
          Key(consent, Keys.Space);
          WaitFor(() => consent.Checked && next.Enabled, "Space approves changes and enables Install");
          Check(next.BackColor != disabledColor, "disabled and enabled Install use distinct colors");
          Check(wizard.AcceptButton == next, "enabled Install is the Enter default");
          Capture(wizard, screenshots, "review");
          Key(consent, Keys.Tab);
          WaitFor(() => next.Focused, "Tab moves from consent to Install");

          Click(next);
          WaitFor(() => Step(wizard, 5), "click transitions to Step 5");
          WaitFor(() => wizard.Controls.Find("Stages", true).Length == 1 &&
            Control<ListBox>(wizard, "Stages").Items.Contains("Installing the shared runtime and selected skills"),
            "real installer subprocess begins");
          Capture(wizard, screenshots, "progress");
          WaitFor(() => Step(wizard, 6), "installer completes", 200000);
          var installed = Existing.Read(paths);
          Check(installed.Installed && installed.Skills.OrderBy(value => value).SequenceEqual(new[] { "claude", "codex" }),
            "complete graphical install created a shared runtime and both skill receipts");
          Check(File.Exists(Path.Combine(paths.Root, "modelmesh.mjs")), "installed runtime launcher exists");
          Capture(wizard, screenshots, "complete");
          Check(next.Text == "Finish" && wizard.AcceptButton == next, "Finish is keyboard accessible");
          next.Select();
          Key(next, Keys.Enter);
          WaitFor(() => wizard.IsDisposed || !wizard.Visible, "Enter activates Finish");
        }
      } finally {
        Environment.SetEnvironmentVariable("CLAUDE_CONFIG_DIR", userClaudeConfig);
        SecurePaths.CheckExistingPath(sandbox);
        var node = Requirements.Inspect(paths).Node;
        if (node != null) Processes.Run(node, new[] { "-e",
          "require('node:fs').rmSync(process.argv[1],{recursive:true,force:true,maxRetries:3})", sandbox },
          paths, Path.GetDirectoryName(sandbox), null, null, null);
      }
    }

    private static T Control<T>(Form wizard, string name) where T : Control {
      return (T)wizard.Controls.Find(name, true).Single();
    }
    private static bool Step(Form wizard, int step) {
      return Control<Label>(wizard, "WizardStep").Text.StartsWith("Step " + step + " of 6", StringComparison.Ordinal);
    }
    private static void Click(Button button) {
      button.PerformClick();
      Application.DoEvents();
    }
    private static void Key(Control control, Keys key) {
      if (!PostMessage(control.Handle, 0x0100, new IntPtr((int)key), new IntPtr(1)) ||
          !PostMessage(control.Handle, 0x0101, new IntPtr((int)key), new IntPtr(unchecked((int)0xc0000001))))
        throw new InvalidOperationException("Could not enqueue a wizard key press.");
      Application.DoEvents();
    }
    private static void Capture(Form wizard, string dir, string name) {
      Application.DoEvents();
      using (var image = new Bitmap(wizard.Width, wizard.Height)) {
        wizard.DrawToBitmap(image, new Rectangle(0, 0, wizard.Width, wizard.Height));
        image.Save(Path.Combine(dir, name + ".png"), ImageFormat.Png);
      }
    }
    private static void Check(bool passed, string label) {
      if (!passed) throw new InvalidOperationException("Failed: " + label);
      Console.WriteLine("PASS " + label);
    }
    private static void WaitFor(Func<bool> ready, string label, int timeout = 18000) {
      var clock = System.Diagnostics.Stopwatch.StartNew();
      while (!ready() && clock.ElapsedMilliseconds < timeout) { Application.DoEvents(); Thread.Sleep(20); }
      Check(ready(), label);
    }
  }
}
