using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;

namespace ModelMeshSetup {
  internal sealed partial class Wizard {
    private void Welcome() {
      Heading(uninstall ? "Uninstall ModelMesh" : "Welcome to ModelMesh.");
      Paragraph("Your AI subscriptions. Working together.", Accent, 16);
      Paragraph("Version " + ReleaseData.Version + "  ·  Local alpha");
      Paragraph(uninstall ? "Review the shared runtime and managed skills before removing them." :
        "Install a shared local runtime and the coding skills you select. The bundle works offline after Windows prerequisites are available.");
      Paragraph("Sign in through your official coding clients. ModelMesh uses eligible coding subscriptions.");
    }

    private void SystemPage() {
      Heading("Check system requirements");
      if (busy) { Paragraph("Checking this Windows installation…"); return; }
      if (ownership?.Skills.Any(item => item.Blocked || item.Migratable) == true)
        Paragraph("Setup found existing skill ownership. Review the locations and owners before continuing.", Accent);
      if (tools != null) {
        Fact("Windows", tools.Windows + " · " + tools.Architecture, tools.Supported);
        Fact("Node.js 24 or newer", tools.Node == null ? (tools.NodeVersion ?? "Not found") + " · Compatible version required" : tools.NodeVersion, tools.Node != null);
        Fact("npm", tools.NpmVersion ?? "Not found next to compatible Node.js", tools.NpmVersion != null);
        Fact("Git", tools.GitVersion ?? "Not available", tools.GitVersion != null);
        Fact("Disk space", tools.FreeBytes.HasValue ? (tools.FreeBytes.Value / (1024d * 1024 * 1024)).ToString("0.0") + " GiB free · 256 MiB required" : "Unavailable",
          tools.FreeBytes >= Requirements.RequiredSpace);
        Fact("OpenAI Codex", tools.Codex == null ? "Launcher not detected" : "Launcher detected");
        Fact("Claude Code", tools.Claude == null ? "Launcher not detected" : "Launcher detected");
        Fact("ModelMesh", existing?.Installed == true ? "Installed " + existing.Version + " · " + existing.Scope + " scope" : "No active installation detected");
        if (ownership != null) foreach (var item in ownership.Skills.Where(candidate => candidate.Kind != "missing"))
          ShowOwnership(item);
        if (tools.Node == null || tools.NpmVersion == null) ExternalLink("Get Node.js with npm", "https://nodejs.org/en/download");
        if (tools.GitVersion == null) ExternalLink("Get Git for Windows", "https://git-scm.com/download/win");
      }
      if (tools?.Ready != true || scanError != null) body.Controls.Add(Command("Check again", "Rescan", async () => await Scan()));
    }

    private void ShowOwnership(OwnershipItem item) {
      Paragraph(item.Name + " · " + item.Owner, item.Blocked ? Copper : Accent);
      Fact("Skill file", item.File);
      if (item.Runtime != null) Fact("Runtime owner", item.Runtime + (item.Version == null ? "" : " · " + item.Version));
      if (item.Blocked) Paragraph(item.Reason + " Keep this skill in place. Select the other provider or use the original owner to resolve the conflict.", Copper);
    }

    private void Agents() {
      Heading(uninstall ? "Managed coding skills" : "Select coding agents");
      if (existing.Installed && !uninstall) {
        var choices = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, BackColor = Surface, ForeColor = Ink,
          AccessibleName = "Installation operation", Name = "Operation" };
        var operations = existing.Current == ReleaseData.RuntimeHash ? new[] { "install", "repair" } :
          Installer.IsNewer(ReleaseData.Version, existing.Version) ? new[] { "update" } : new string[0];
        operations = operations.Concat(existing.Previous != null ? new[] { "rollback", "uninstall" } : new[] { "uninstall" }).ToArray();
        choices.Items.AddRange(operations.Select(ActionName).Cast<object>().ToArray());
        choices.SelectedIndex = Array.IndexOf(operations, operation);
        choices.SelectedIndexChanged += (sender, args) => { operation = operations[choices.SelectedIndex]; Render(); };
        body.Controls.Add(choices);
      }
      var editable = operation != "rollback" && operation != "uninstall";
      Provider("codex", "OpenAI Codex", tools.Codex != null, editable, codex, Green, value => codex = value);
      Provider("claude", "Claude Code", tools.Claude != null, editable, claude, Copper, value => claude = value);
      Paragraph("Launcher detection shows local availability. Use the official client for authentication and ModelMesh plan-only mode to check subscription eligibility.");
      Paragraph("Cross-provider orchestration requires two eligible subscriptions. The current alpha uses user-mediated handovers.");
    }

    private void Provider(string id, string label, bool detected, bool editable, bool choice, Color color, Action<bool> change) {
      var managed = existing.Skills.Contains(id);
      var owner = ownership?.Skills.FirstOrDefault(item => item.Provider == id);
      var checkbox = new CheckBox { Name = id, Text = label + (owner?.Blocked == true ? " · ownership conflict" :
        owner?.Migratable == true ? " · migration available" : managed ? " · already managed" :
        detected ? " · launcher detected" : " · launcher not detected"), AutoSize = true, Enabled = editable && !managed,
        Checked = choice, ForeColor = color, Padding = new Padding(0, 4, 0, 4) };
      if (owner?.Blocked == true) checkbox.Enabled = false;
      checkbox.CheckedChanged += (sender, args) => { change(checkbox.Checked); Buttons(); };
      body.Controls.Add(checkbox);
    }

    private void Review() {
      Heading(operation == "uninstall" ? "Review removal" : "Review installation");
      Fact("Operation", ActionName(operation));
      Fact("Location", paths.Root);
      Fact("Version", operation == "uninstall" ? existing.Version : operation == "rollback" ? "Previously retained runtime" : ReleaseData.Version);
      Fact("Shared runtime", "One local installation");
      var skills = operation == "rollback" || operation == "uninstall" ? existing.Skills :
        existing.Skills.Concat(codex ? new[] {"codex"} : new string[0]).Concat(claude ? new[] {"claude"} : new string[0]).Distinct().ToArray();
      Fact("Skills", skills.Length == 0 ? "None" : String.Join(", ", skills.Select(item => item == "codex" ? "OpenAI Codex" : "Claude Code")));
      if (skills.Contains("codex")) Fact("Codex skill folder", SkillFolder("codex"));
      if (skills.Contains("claude")) Fact("Claude Code skill folder", SkillFolder("claude"));
      Fact("Required disk space", "256 MiB free");
      Fact("Billing", "Subscription-only · API fallback disabled");
      Paragraph("Setup manages the listed skill files and shared runtime. Provider settings and project history are preserved.");
      var migration = SelectedOwnership().Where(item => item.Migratable).ToArray();
      if (migration.Length > 0) {
        Paragraph("Migration backs up the selected skill files and relevant configuration in a private user folder.", Accent);
        foreach (var item in migration) ShowOwnership(item);
        Paragraph("Close active ModelMesh commands and coding clients before continuing. Project history and performance data stay in their current locations.");
      }
    }

    private string SkillFolder(string provider) {
      var localName = provider == "codex" ? ".agents" : ".claude";
      var parent = paths.Project != null ? Path.Combine(paths.Project, localName) :
        provider == "claude" && tools.ClaudeConfig != null ? tools.ClaudeConfig : Path.Combine(paths.Profile, localName);
      return Path.Combine(parent, "skills", "modelmesh-delegate");
    }
  }
}
