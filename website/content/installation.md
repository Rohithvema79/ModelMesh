## Windows setup wizard

On Windows 11, download and open [ModelMesh-Setup.exe](/downloads). The wizard checks for Node.js 24 or later with npm, Git, disk space, existing installations and coding client launchers. Install any missing prerequisites through their official installers, then check again.

Choose Codex, Claude Code, or both. Review the per-user installation and approve changes to the managed skill files. After setup, open or restart your official coding client. Sign in there with an eligible coding subscription and try [plan-only mode](/docs/plan-only-mode).

Open Setup again for maintenance. Installed apps also lists ModelMesh for removal. The local alpha executable is unsigned and Windows may warn or block execution under its security policy. Compare the download against the published checksum.

## Advanced offline bundle · Windows verified

With the internal offline archive, extract the files into a new directory. In PowerShell, run the installer from that directory. The shared runtime is stored under `%LOCALAPPDATA%/ModelMesh` by default.

```command
node installers/modelmesh-install.mjs install --provider both --approve-user
node installers/modelmesh-install.mjs status
```

## Linux · installation validation pending

Extract the bundle into a new directory with your system archive tool. The expected default runtime path is `${XDG_DATA_HOME:-~/.local/share}/ModelMesh`. Use the same Node installer invocation from the extracted directory. Actual Linux installation and execution are pending.

## macOS · installation validation pending

Extract the bundle into a new directory. The expected default runtime path is `~/Library/Application Support/ModelMesh`. Use the same Node installer invocation from the extracted directory. Actual macOS installation and execution are pending.

## Install the runtime or an individual skill

Use `--provider none` to install just the shared runtime. Choose `--provider codex` for Codex or `--provider claude` for Claude Code. To add a second skill, rerun `install` with its provider and the same release and scope. The compatible runtime is reused.

The user-scope option `--approve-user` authorizes writes to the official skill directories. For project-only installation, replace it with `--project "PATH_TO_PROJECT"` using your project directory. Keep a chosen `--root "ABSOLUTE_DATA_PATH"` consistent across commands. The installer prints the stable launcher path and detects official clients without signing in or starting model turns.

## Update, repair, roll back and uninstall

Use the newer release’s installer for an update and the current release’s installer for a repair. Use the same scope for maintenance. Close runtime sessions before changing the installation.

```command
node installers/modelmesh-install.mjs update --approve-user
node installers/modelmesh-install.mjs repair --approve-user
node installers/modelmesh-install.mjs rollback --approve-user
```

Rollback activates the previous retained runtime slot. See [uninstallation](/docs/uninstallation) for removal and history behavior. Continue with [quick start](/docs/quick-start) or [check account eligibility](/docs/account-eligibility).
