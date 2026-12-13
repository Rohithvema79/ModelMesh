using System;
using System.Drawing;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace ModelMeshSetup {
  internal static class Program {
    [STAThread]
    internal static void Main(string[] args) {
      if (args.Length > 1 || (args.Length == 1 && args[0] != "--uninstall")) return;
      Application.EnableVisualStyles();
      Application.SetCompatibleTextRenderingDefault(false);
      Application.Run(new Wizard(SetupPaths.Current(), args.Length == 1));
    }
  }

  internal sealed partial class Wizard : Form {
    private static readonly Color Ink = ColorTranslator.FromHtml("#f7f8ff");
    private static readonly Color Muted = ColorTranslator.FromHtml("#9da0b3");
    private static readonly Color Ground = ColorTranslator.FromHtml("#08090e");
    private static readonly Color Surface = ColorTranslator.FromHtml("#161621");
    private static readonly Color Accent = ColorTranslator.FromHtml("#b9b5ff");
    private static readonly Color Green = ColorTranslator.FromHtml("#63d8a0");
    private static readonly Color Copper = ColorTranslator.FromHtml("#edaa7e");
    private static readonly string[] Titles = { "Welcome", "Requirements", "Coding agents", "Review", "Installation", "Finish" };
    private readonly SetupPaths paths;
    private readonly bool uninstall, register;
    private readonly Func<Requirements> probe;
    private readonly Label stepCaption;
    private readonly FlowLayoutPanel body;
    private readonly TableLayoutPanel actionGate;
    private readonly CheckBox consentCheck;
    private readonly Label blockedReason;
    private readonly Button back, next, cancel;
    private int step;
    private string operation, selected, scanError;
    private bool codex, claude, busy, committing;
    private Requirements tools;
    private Existing existing;
    private OwnershipReport ownership;
    private SetupResult outcome;
    private CancellationTokenSource stop;
    private ListBox stages;

    internal Wizard(SetupPaths paths, bool uninstall, Func<Requirements> probe = null, bool register = true) {
      this.paths = paths; this.uninstall = uninstall; this.probe = probe ?? (() => Requirements.Inspect(paths)); this.register = register;
      Text = "ModelMesh Setup";
      AccessibleName = Text;
      StartPosition = FormStartPosition.CenterScreen;
      Size = new Size(800, 710);
      MinimumSize = new Size(680, 595);
      Font = new Font("Segoe UI", 10);
      AutoScaleMode = AutoScaleMode.Font;
      BackColor = Ground;
      ForeColor = Ink;
      var grid = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4 };
      grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 80));
      grid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
      grid.RowStyles.Add(new RowStyle(SizeType.AutoSize));
      grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 70));
      var header = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, BackColor = Surface, Padding = new Padding(22, 0, 22, 0) };
      header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 230));
      header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
      header.Controls.Add(new Brand { Dock = DockStyle.Fill, AccessibleName = "ModelMesh" }, 0, 0);
      stepCaption = new Label { Dock = DockStyle.Fill, ForeColor = Accent, TextAlign = ContentAlignment.MiddleRight, Name = "WizardStep" };
      header.Controls.Add(stepCaption, 1, 0);
      grid.Controls.Add(header, 0, 0);
      body = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false,
        AutoScroll = true, Padding = new Padding(24, 16, 24, 6), Name = "PageContent" };
      body.SizeChanged += (sender, args) => SizeBody();
      grid.Controls.Add(body, 0, 1);
      actionGate = new TableLayoutPanel { Name = "ActionGate", Dock = DockStyle.Fill, AutoSize = true,
        AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 1, RowCount = 2, BackColor = Surface,
        Padding = new Padding(23, 8, 23, 4), Margin = Padding.Empty };
      actionGate.RowStyles.Add(new RowStyle(SizeType.AutoSize));
      actionGate.RowStyles.Add(new RowStyle(SizeType.AutoSize));
      consentCheck = new CheckBox { Name = "Consent", Text = "I approve these changes to the runtime and managed skills.",
        AutoSize = true, Margin = new Padding(0, 0, 0, 3), ForeColor = Ink, TabIndex = 0 };
      consentCheck.CheckedChanged += (sender, args) => Buttons();
      blockedReason = new Label { Name = "BlockedReason", AutoSize = true, Margin = Padding.Empty,
        ForeColor = Copper, UseMnemonic = false, TabStop = false };
      actionGate.Controls.Add(consentCheck, 0, 0);
      actionGate.Controls.Add(blockedReason, 0, 1);
      actionGate.SizeChanged += (sender, args) => SizeActionGate();
      grid.Controls.Add(actionGate, 0, 2);
      var footer = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft, WrapContents = false,
        BackColor = Surface, Padding = new Padding(18, 12, 18, 0) };
      next = Command("Continue", "Next", () => Next(), true);
      cancel = Command("Cancel", "Cancel", Cancel);
      back = Command("Back", "Back", () => { if (step > 0 && step < 4 && !busy) { step--; Render(); } });
      footer.Controls.AddRange(new Control[] { next, cancel, back });
      next.TabIndex = 0; back.TabIndex = 1; cancel.TabIndex = 2;
      grid.Controls.Add(footer, 0, 3);
      Controls.Add(grid);
      AcceptButton = next;
      CancelButton = cancel;
      FormClosing += (sender, args) => {
        if (!busy) return;
        args.Cancel = true;
        if (!committing && stop != null) stop.Cancel();
      };
      Render();
    }

    private async void Next() {
      if (busy || ForwardBlocker() != null) { Buttons(); return; }
      switch (step) {
        case 0: step = 1; await Scan(); break;
        case 1: step = 2; Render(); break;
        case 2:
          selected = operation == "rollback" || operation == "uninstall" ? null :
            codex && claude ? "both" : codex ? "codex" : claude ? "claude" : null;
          consentCheck.Checked = false;
          consentCheck.Text = SelectedOwnership().Any(item => item.Migratable)
            ? "I approve backup and migration of the listed skills."
            : "I approve these changes to the runtime and managed skills.";
          step = 3; Render(); consentCheck.Select(); break;
        case 3: await Apply(); break;
        case 5: Close(); break;
      }
    }
    private void Cancel() {
      if (!busy) { Close(); return; }
      if (!committing && stop != null) { stop.Cancel(); cancel.Enabled = false; cancel.Text = "Cancelling…"; }
    }
    private Task Scan() {
      busy = true; scanError = null; tools = null; ownership = null; Render();
      return Task.Run(() => {
        try {
          var detected = probe();
          var installed = Existing.Read(paths);
          var detectedOwnership = detected.Ready ? new Installer(paths, detected, false).InspectOwnership() : null;
          Invoke(new Action(() => {
            tools = detected;
            existing = installed;
            ownership = detectedOwnership;
            if (existing.Installed && existing.Scope != (paths.Project == null ? "user" : "project"))
              scanError = "This runtime uses a different installation scope. Use its original installer for maintenance.";
            if (uninstall && !existing.Installed) scanError = "No active ModelMesh installation was found.";
            codex = SelectInitially("codex", tools.Codex != null);
            claude = SelectInitially("claude", tools.Claude != null);
            operation = uninstall ? "uninstall" : !existing.Installed || existing.Current == ReleaseData.RuntimeHash ? "install" :
              Installer.IsNewer(ReleaseData.Version, existing.Version) ? "update" : existing.Previous != null ? "rollback" : "uninstall";
          }));
        } catch (Exception error) {
          Invoke(new Action(() => scanError = "Setup could not read the system or existing installation. " + error.Message));
        } finally {
          Invoke(new Action(() => { busy = false; Render(); }));
        }
      });
    }
    private Task Apply() {
      step = 4; busy = true; committing = false;
      stop = new CancellationTokenSource();
      var migrationToken = SelectedOwnership().Any(item => item.Migratable) ? ownership.Token : null;
      Render();
      return Task.Run(() => {
        SetupResult result;
        try {
          var currentTools = probe();
          stop.Token.ThrowIfCancellationRequested();
          if (currentTools.Blocker != null) throw new System.IO.IOException(currentTools.Blocker);
          if (!String.Equals(currentTools.ClaudeConfig, tools.ClaudeConfig, StringComparison.OrdinalIgnoreCase) ||
              !String.Equals(currentTools.CodexConfig, tools.CodexConfig, StringComparison.OrdinalIgnoreCase) ||
              !String.Equals(currentTools.StateConfig, tools.StateConfig, StringComparison.OrdinalIgnoreCase))
            throw new System.IO.IOException("Configuration locations changed after review. Reopen Setup to approve the current folders.");
          result = new Installer(paths, currentTools, register).Apply(operation, selected, existing.Current, stop.Token,
            message => Invoke(new Action(() => { stages.Items.Add(message); stages.TopIndex = Math.Max(0, stages.Items.Count - 1); })),
            () => Invoke(new Action(() => { committing = true; Buttons(); })), migrationToken);
        } catch (OperationCanceledException) {
          result = new SetupResult { Cancelled = true, Message = "Setup was cancelled before changes were applied." };
        } catch (Exception error) {
          result = new SetupResult { Message = "ModelMesh setup did not finish.", Details = error.Message };
        }
        Invoke(new Action(() => { outcome = result; busy = false; stop.Dispose(); stop = null; step = 5; Render(); }));
      });
    }
    private void Render() {
      body.SuspendLayout();
      foreach (var control in body.Controls.Cast<Control>().ToArray()) control.Dispose();
      body.AutoScrollPosition = Point.Empty;
      stepCaption.Text = "Step " + (step + 1) + " of " + Titles.Length + "  ·  " + Titles[step];
      switch (step) {
        case 0: Welcome(); break;
        case 1: SystemPage(); break;
        case 2: Agents(); break;
        case 3: Review(); break;
        case 4: ProgressPage(); break;
        case 5: Complete(); break;
      }
      SizeBody(); body.ResumeLayout(true); Buttons();
    }
    private string ForwardBlocker() {
      if (step < 1 || step > 3) return null;
      var prerequisite = scanError ?? (tools == null ? "Complete the system requirements check." : tools.Blocker);
      if (prerequisite != null) return prerequisite;
      if (step == 1) return null;
      var blocked = SelectedOwnership().FirstOrDefault(item => item.Blocked);
      if (blocked != null) return blocked.Name + " must be resolved before Setup can continue. See System Requirements for the owner and location.";
      if ((operation == "uninstall" || operation == "rollback") && SelectedOwnership().Any(item => item.Migratable))
        return "Repair ownership before using removal or rollback. Review the existing skills in System Requirements.";
      if (operation != "repair" && operation != "uninstall" && operation != "rollback" &&
          !codex && !claude && existing.Skills.Length == 0)
        return "Select Codex or Claude Code to continue.";
      if (step == 3 && !consentCheck.Checked)
        return "Approve the changes above to enable " + ActionName(operation) + ".";
      return null;
    }

    private bool SelectInitially(string provider, bool clientDetected) {
      var item = ownership?.Skills.FirstOrDefault(candidate => candidate.Provider == provider);
      return item?.Blocked != true && (clientDetected || item?.Migratable == true || existing.Skills.Contains(provider));
    }

    private OwnershipItem[] SelectedOwnership() {
      var items = ownership?.Skills ?? new OwnershipItem[0];
      return items.Where(item => existing.Skills.Contains(item.Provider) ||
        (operation != "uninstall" && operation != "rollback" && (item.Provider == "codex" ? codex : claude))).ToArray();
    }

    private void Buttons() {
      back.Visible = step > 0 && step < 4;
      back.Enabled = !busy;
      cancel.Visible = step < 5;
      cancel.Text = "Cancel";
      cancel.Enabled = !busy || (step == 4 && !committing && stop != null && !stop.IsCancellationRequested);
      next.Text = step == 5 ? "Finish" : step == 3 ? ActionName(operation) : "Continue";
      var reason = busy ? null : ForwardBlocker();
      consentCheck.Visible = step == 3;
      blockedReason.Text = reason ?? "";
      blockedReason.Visible = reason != null;
      actionGate.Visible = step == 3 || reason != null;
      next.AccessibleDescription = reason ?? "";
      next.Enabled = !busy && step != 4 && reason == null;
      next.BackColor = next.Enabled ? Accent : Surface;
      next.ForeColor = next.Enabled ? Ground : Muted;
      next.FlatAppearance.BorderColor = next.Enabled ? Accent : Muted;
      AcceptButton = next.Enabled ? next : null;
    }
    private void SizeActionGate() {
      var width = Math.Max(1, actionGate.ClientSize.Width - actionGate.Padding.Horizontal);
      consentCheck.MaximumSize = new Size(width, 0);
      blockedReason.MaximumSize = new Size(width, 0);
    }
    private static string ActionName(string action) {
      switch (action) {
        case "update": return "Upgrade";
        case "repair": return "Repair";
        case "rollback": return "Roll back";
        case "uninstall": return "Uninstall";
        default: return "Install";
      }
    }
  }
}
