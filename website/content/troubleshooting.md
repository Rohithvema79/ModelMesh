## Skill discovery and installation scope

Confirm the installer scope matches the official client’s working directory. From the release root, check the installed launcher and skill locations.

```command
node installers/modelmesh-install.mjs status
```

If an existing skill is owned by a different installation or its files were edited, inspect the installer’s report and use the manager that owns that skill.

## Eligibility and quota

Review the official client’s account and run [plan-only](/docs/plan-only-mode). Billing can remain unknown even after sign-in. Refresh stale observations before routing. Use the launcher printed by the installer with `doctor --no-live-codex` for local diagnostics.

## Interrupted project

Keep the initiating directory or configured state root consistent. Follow [worker recovery](/docs/worker-recovery) to resume a checkpoint. Close runtime and worker sessions before maintenance if the installer reports that the runtime is active.
