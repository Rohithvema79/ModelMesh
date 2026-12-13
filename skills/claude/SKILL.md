---
name: modelmesh-delegate
description: Use ModelMesh when explicitly requested to plan and coordinate coding with eligible subscriptions.
---

# ModelMesh

Activate on an explicit ModelMesh request or `/modelmesh-delegate`. If assigned a worker or reviewer role, follow the handover and never start or resume orchestration. Implementation requires actual staged files in the owned paths, unchanged read-only contracts, and a structured result. Report blockers and incomplete work truthfully. Keep native approvals enabled.

## Shared runtime

Use the installed ModelMesh command from the project directory. Verify it with `--release-info` before dispatch. This skill uses protocol 1. For detailed workflows, load the [shared workflow reference](references/WORKFLOW.md) when needed.

## Coordinate

1. Run `modelmesh workflow inspect` and `modelmesh workflow schema`. Build a plan from the committed Git base, with origin `claude`, authoritative contracts, exact file ownership, independent tasks and acceptance checks. Send it to `modelmesh workflow start --plan - --plan-only`.
2. Explain eligible subscriptions, quota and context evidence, decisions and blockers. Stop here for plan-only. With fewer than two eligible subscriptions, stop before implementation. Ask before using `--allow-single-agent` when exactly one qualifies. Never use API credits, unknown billing or paid fallback.
3. Start or resume only after the required approvals. Use `--run-reviewed-code` only after review and user authorization. Give the user the official-client handover and ask them to confirm subscription billing and native permissions before opening it. Do not start a provider turn yourself.
4. Import the actual JSON result and resume. Use workflow summary for validated checkpoints, pending actions and genuine quota or overlap evidence. Treat fixtures as simulated.
