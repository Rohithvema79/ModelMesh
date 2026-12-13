using System.Collections.Generic;
using System.Linq;

namespace ModelMeshSetup {
  internal sealed class OwnershipItem {
    internal string Provider, File, Kind, Owner, Runtime, Version, Reason;
    internal string Name { get { return Provider == "codex" ? "OpenAI Codex" : "Claude Code"; } }
    internal bool Migratable { get { return Kind == "development" || Kind == "packaged"; } }
    internal bool Blocked { get { return Kind == "blocked"; } }
  }

  internal sealed class OwnershipReport {
    internal string Token;
    internal OwnershipItem[] Skills;

    internal static OwnershipReport Parse(string output) {
      var data = Installer.Json(output);
      return new OwnershipReport {
        Token = (string)data["token"],
        Skills = Installer.Items(data["skills"]).Cast<Dictionary<string, object>>().Select(item => new OwnershipItem {
          Provider = Text(item, "provider"), File = Text(item, "file"), Kind = Text(item, "kind"),
          Owner = Text(item, "owner"), Runtime = Text(item, "runtime"), Version = Text(item, "version"), Reason = Text(item, "reason"),
        }).ToArray(),
      };
    }

    private static string Text(Dictionary<string, object> values, string name) {
      return values.TryGetValue(name, out var value) ? value as string : null;
    }
  }
}
