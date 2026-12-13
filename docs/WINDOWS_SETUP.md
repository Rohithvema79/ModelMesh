# Install ModelMesh on Windows

The Windows 11 local alpha is available through the [local download page](http://127.0.0.1:3000/downloads). Use the **Download ModelMesh** button and open `ModelMesh-Setup.exe`. The application is unsigned. Compare its SHA-256 with the fingerprint on the download page or in the [release checksum file](../release/checksums.sha256). Windows security policy can warn about or block unsigned applications.

1. Choose **Continue** and review the system checks. Setup requires Windows 11 on x64 or Arm64, Node.js 24 or newer with npm, Git, and at least 256 MiB of free disk space for staging and installation. The wizard has links to the official Node.js and Git installers if those tools are missing.
2. Select OpenAI Codex, Claude Code, or both. A detected launcher indicates the client is available locally. Sign in and check subscription eligibility separately in your official client and with ModelMesh plan-only mode.
3. Review the location, selected skills, and managed files. Select the approval checkbox directly above **Install**. With the keyboard, press Space to approve and Tab to move to **Install**. Setup installs the runtime under `%LOCALAPPDATA%\ModelMesh` for the current Windows user. It installs the selected skill files and records their link to that runtime.
4. Open or restart the official coding client. Try **Use ModelMesh to build a full-stack application. Start in plan-only mode.** Cross-provider execution requires two eligible subscriptions. The local alpha uses user-mediated handovers.

## Maintain or remove ModelMesh

Open the matching Setup executable to add a skill or repair an installation. Use Setup from a newer release to upgrade. Select **Roll back** when a prior runtime slot is available. Choose **Uninstall** in Windows **Settings → Apps → Installed apps → ModelMesh**, or from the wizard's maintenance menu.

Close active ModelMesh commands before maintenance. The installer preserves provider settings, unmanaged or edited skills, and project history. If a skill has local edits, use the original installation owner to resolve the conflict before retrying. A failed operation displays recovery instructions and the location of its local log. Cancellation is available before Setup begins changing the shared runtime and skills.

## Migrate an existing installation

On **System Requirements**, review each detected skill's location, version, and runtime owner. Setup recognizes the verified Phase 5 development receipts and compatible packaged owners. For a verified skill, leave the provider selected, review the migration, and select the **I approve backup and migration of the listed skills** checkbox above **Install**. Selecting another provider leaves unrelated and unselected skills in place.

Setup makes a private backup of the selected skill files and relevant configuration before changing ownership. The completion screen's **View diagnostics** shows the backup directory under `%LOCALAPPDATA%\ModelMesh Setup\Migration backups`. Keep the backup private because it can contain provider configuration. Project history and performance data remain in their current locations.

If ownership cannot be verified, check the path and reason on **System Requirements**. Use the original installer or leave that provider unselected. After a failed migration, follow the recovery message and keep the backup until the original skills and runtime status have been checked.

The existing `.tgz` archive stays available as an internal release artifact. See the [advanced offline installation guide](INSTALL.md) for the original command-line process and other platforms.

