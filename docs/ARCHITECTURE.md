# ModelMesh architecture

ModelMesh is a single local Node.js CLI. An explicit router selects the requested adapter. The coordination engine validates the task, checks the session and role, stages approved context, then records dispatch and the resulting state.

```mermaid
flowchart LR
    I[Initiating client] --> C[Local ModelMesh CLI]
    C --> R[Explicit router]
    R --> E[Coordinator]
    E --> S[(Local SQLite history)]
    E --> W[Staged workspace]
    W --> H[User opens official client]
    H --> J[Reviewed JSON result]
    J --> C
    E --> M[Deterministic mock adapter]
```

## Modules

| Area | Responsibilities |
| --- | --- |
| `src/cli` | Arguments, diagnostic reports, calculator experiments |
| `src/protocols` | Zod task, result, state, event and quota contracts |
| `src/core/routing` | Explicit selection, task advisory scoring and project assignment under provider reservations |
| `src/core/coordination` | Task bridge, dependency graph, contract revisions, project scheduling, and Git integration |
| `src/core/context` | Narrow workspace staging, baseline fingerprints, file ownership verification |
| `src/core/process` | Shell-free spawning, bounded streams, JSONL parsing and process-tree cleanup |
| `src/adapters` | Codex, Claude Code and mock adapter implementation |
| `src/security` | Path checks, redaction and delegation role checks |
| `src/storage` | SQLite task history, project leases, durable project state and session file exports |

## State and ownership

The SQLite database is authoritative. Task IDs are globally unique within one state directory. Registration and transitions use immediate transactions to serialize competing claims. A session has one declared origin and a configurable task limit. Dependencies must be completed in that session. Attached workers or reviewers may reference a completed root orchestrator task at depth 1. Worker and reviewer dispatches are rejected in staged directories and in processes marked with those roles.

Events record creation, validation, queuing, execution and outcomes. Dispatch polls for cancellations issued by another CLI instance. Stopping a manual handover prevents a result import and leaves the native client under the user's control. A process interruption can leave a stale record. `cancel` can close an abandoned task whose owner PID is no longer alive, then the operator can submit a new task ID. Timeouts govern ModelMesh-owned attempts. The awaiting-approval state is available for future adapters that surface native approval events.

```text
.modelmesh/
  config.json
  logs/SESSION_ID.jsonl
  state/modelmesh.sqlite
  sessions/SESSION_ID/
    requirements.md
    tasks.json
    events.jsonl
    handover.md
    results/TASK_ID.json
    packages/TASK_ID/
      task.json
      requirements.md
      baseline.json
      workspace.json
      handover.md
      worker-result.json
```

The per-task package is private local state. Its `workspace.json` points to a per-task system temporary directory outside the source checkout. Open only the reported `workspace` path in the worker client. This keeps native Git discovery away from the source checkout. If the OS clears temporary files before import, regenerate the handover with fresh IDs. Session JSON views and event logs are derived from SQLite. `status` regenerates views after an interrupted export. Keep the state directory on a local disk under the ownership of the initiating user.

## Extension points

The advisory `route` command evaluates normalized observations and comparable execution history without handing work to a provider. It is independent of dispatch and provides a recommendation and the eligibility checks behind it. [Routing algorithms and validation](ROUTING.md)

Project execution reuses that scorer inside a bounded allocation search. The project coordinator holds a local lease, refreshes quota, admits a dependency-ready wave, and calls the task bridge. Candidate changes pass local validation in detached Git worktrees before the dedicated integration branch is fast-forwarded. The source checkout remains separate. [Project coordination](PROJECTS.md)

Implement `AgentAdapter` and register it with `AgentRegistry`. Declare supported task roles, execution modes and telemetry. Use the shared process runner for supported CLI commands and normalize provider outcomes into `AgentResult`. Preserve unknown fields in quota and usage. The router takes a small request so later capacity and dependency decisions can be added without changing adapter contracts.
