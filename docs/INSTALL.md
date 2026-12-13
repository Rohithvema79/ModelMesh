# Install ModelMesh

ModelMesh coordinates development through eligible AI coding subscriptions. You need a supported version of Node.js (24 or later with npm), Git, and the official Codex or Claude Code client for each skill you plan to use. You can install either skill on its own. Subscription execution across providers requires two eligible agents. The workflow asks for permission before proceeding with just one.

Extract the all-in-one offline archive into a new directory, or keep the full release directory together. From its root, run the installer with a provider choice and a scope.

```sh
node installers/modelmesh-install.mjs install --provider both --approve-user
node installers/modelmesh-install.mjs status
```

`--approve-user` authorizes writes to user-level skill directories. For a project-only install, replace it with `--project "/path/to/project"`. Use `--provider codex`, `--provider claude`, or `--provider none` for runtime only. Add the other skill by repeating `install` with the same release and scope. The installer reuses the existing compatible runtime. It detects clients without signing in or running a model. It preserves existing edited skills, unrelated files and provider settings. Use the manager that originally installed any skill it reports as owned by a different installation.

The installer prints the shared launcher path. Keep the complete release for maintenance. Use `--root "/absolute/custom/data/path"` consistently to change the installation location. Defaults are `%LOCALAPPDATA%/ModelMesh` on Windows, `${XDG_DATA_HOME:-~/.local/share}/ModelMesh` on Linux and `~/Library/Application Support/ModelMesh` on macOS. Skill discovery uses `.agents/skills` for Codex and `.claude/skills` for Claude in the selected scope, including Claude's supported config-dir override.

## Use the installed skills

Open your Git project in the official coding client. Request ModelMesh explicitly, or use `$modelmesh-delegate` in Codex or `/modelmesh-delegate` in Claude Code. Ask for plan-only to inspect resources and routing without generating code. The workflow reports authentication, billing, quota freshness and available execution modes using supported provider interfaces. Sign in through the provider's own client.

During execution, review the native handover, verify the intended subscription and keep native permission prompts enabled. Review acceptance code and staged changes before approving their execution. Unverified billing, API credits, free accounts and third-party accounts cannot take part in subscription orchestration. The provider compatibility guide explains the limits of automatic execution.

## Maintenance

Use the same scope for all skill operations. Pass `--approve-user` for user-level changes. Use the newer release's installer for update and the current release artifacts for repair.

```sh
node installers/modelmesh-install.mjs update --approve-user
node installers/modelmesh-install.mjs repair --approve-user
node installers/modelmesh-install.mjs rollback --approve-user
node installers/modelmesh-install.mjs uninstall --approve-user
```

Maintenance blocks while the shared launcher is in use. Close direct runtime sessions and independent provider worker sessions before maintenance. Rollback switches to the previous retained runtime version. Project checkpoints, telemetry and SQLite history stay in the project state location or your configured `MODELMESH_HOME`. Uninstall removes managed skill files and owned version slots and leaves a small installer record and launcher so the same root can be reused. Rerun install to reactivate it.

## Troubleshooting and privacy

Run `node "<shared launcher>" doctor`. Add `--project ID` for recovery information, or `--no-live-codex` to skip the read-only Codex quota request. An explicit `--export NEW_FILE` writes a local allowlisted report for inspection before sharing. It omits paths, IDs, prompts, source, provider payloads and credentials. ModelMesh has no external diagnostic transmission or background update feature.

The standalone skill archives contain `SKILL.md`, supporting references and package metadata. The installer checks both archive descriptors against the shared runtime version and installs the corresponding files from the runtime bundle. These skill archives include no runtime copies.
