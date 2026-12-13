using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace ModelMeshSetup {
  internal sealed partial class Wizard {
    private void ProgressPage() {
      Heading(operation == "uninstall" ? "Removing ModelMesh" : "Setting up ModelMesh");
      Paragraph("Cancel is available while Setup verifies and extracts the bundle. Once installation changes begin, Setup finishes the operation.");
      stages = new ListBox { Name = "Stages", AccessibleName = "Installation stages", BackColor = Surface,
        ForeColor = Ink, IntegralHeight = false, Height = 215 };
      stages.Items.Add("Rechecking system requirements");
      body.Controls.Add(stages);
    }

    private void Complete() {
      Heading(outcome.Message);
      if (outcome.Succeeded && operation != "uninstall") {
        Paragraph("Open or restart your coding client and sign in with an eligible subscription. Start with a plan-only request.");
        Paragraph("Use ModelMesh to build a full-stack application.", Accent, 15);
        if (outcome.Message == "ModelMesh migration completed.")
          Paragraph("Open View diagnostics for the migration backup location.");
      } else if (outcome.Succeeded) {
        Paragraph("Managed runtime versions and skills were removed. Project history and provider settings are preserved.");
      } else if (!outcome.Cancelled) {
        Paragraph(outcome.Details, Copper);
        if (outcome.Evidence != null) Paragraph("Recovery log  " + outcome.Evidence);
      }
      if (outcome.Details != null) body.Controls.Add(Command("View diagnostics", "Diagnostics", () => ShowText("Setup diagnostics", outcome.Details)));
      if (!String.IsNullOrEmpty(outcome.Documentation))
        body.Controls.Add(Command("View documentation", "Documentation", () => ShowText("Installation guide", outcome.Documentation)));
    }

    private void ShowText(string title, string text) {
      using (var dialog = new Form { Text = title, StartPosition = FormStartPosition.CenterParent, Size = new Size(685, 470), BackColor = Ground }) {
        dialog.Controls.Add(new TextBox { Dock = DockStyle.Fill, Multiline = true, ScrollBars = ScrollBars.Vertical, ReadOnly = true, BackColor = Surface,
          ForeColor = Ink, Text = text.Replace("\r\n", "\n").Replace("\n", "\r\n"), Font = Font, AccessibleName = title });
        dialog.ShowDialog(this);
      }
    }
    private void Heading(string text) { Paragraph(text, Ink, 24, FontStyle.Bold); }
    private void Fact(string label, string value, bool? passed = null) {
      Paragraph(label + "   " + value, passed == true ? Green : passed == false ? Copper : Muted);
    }
    private void Paragraph(string text, Color? color = null, float size = 10, FontStyle style = FontStyle.Regular) {
      body.Controls.Add(new Label { Text = text, ForeColor = color ?? Muted, AutoSize = true,
        Font = new Font(Font.FontFamily, size, style), Margin = new Padding(0, 2, 0, size > 14 ? 14 : 7), UseMnemonic = false });
    }
    private void ExternalLink(string text, string url) {
      var link = new LinkLabel { Text = text, AutoSize = true, LinkColor = Accent, ActiveLinkColor = Ink, VisitedLinkColor = Accent };
      link.LinkClicked += (sender, args) => {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception) { ShowText(text, url); }
      };
      body.Controls.Add(link);
    }
    private void SizeBody() {
      var width = Math.Max(250, body.ClientSize.Width - body.Padding.Horizontal - SystemInformation.VerticalScrollBarWidth);
      foreach (Control child in body.Controls) {
        if (child is Label || child is CheckBox) child.MaximumSize = new Size(width, 0);
        else if (child is ListBox || child is ComboBox) child.Width = width;
      }
    }
    private static Button Command(string text, string name, Action click, bool primary = false) {
      var button = new Button { Name = name, Text = text, AutoSize = true, MinimumSize = new Size(97, 37), FlatStyle = FlatStyle.Flat,
        BackColor = primary ? Accent : Surface, ForeColor = primary ? Ground : Ink, Padding = new Padding(9, 0, 9, 0), UseVisualStyleBackColor = false };
      button.FlatAppearance.BorderColor = Accent;
      button.Click += (sender, args) => click();
      return button;
    }

    private sealed class Brand : Control {
      protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        var y = Height / 2f;
        var top = new PointF(18, y - 20);
        var bottom = new PointF(18, y + 20);
        var lt = new PointF(1, y - 10); var rt = new PointF(35, y - 10);
        var lb = new PointF(1, y + 10); var rb = new PointF(35, y + 10);
        using (var pen = new Pen(Accent, 1.6f)) {
          e.Graphics.DrawLines(pen, new[] { top, rt, rb, bottom, lb, lt, top, bottom });
          e.Graphics.DrawLine(pen, lt, rb); e.Graphics.DrawLine(pen, rt, lb);
        }
        using (var dot = new SolidBrush(Accent)) e.Graphics.FillEllipse(dot, 15, y - 3, 6, 6);
        using (var font = new Font("Segoe UI", 15, FontStyle.Bold))
          TextRenderer.DrawText(e.Graphics, "ModelMesh", font, new Rectangle(44, 0, Width - 44, Height), Ink,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
      }
    }
  }
}
