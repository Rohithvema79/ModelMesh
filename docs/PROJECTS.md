# Project coordination

ModelMesh coordinates related tasks from a local project plan. The routing engine estimates assignments and capacity. The coordinator runs the validated graph, imports worker results, validates candidates, and publishes verified checkpoints in a separate Git repository. Activation remains explicit. Live adapters prepare native client handovers, and the stock demo runs deterministic mock workers.

The skills turn a natural-language request into a structured project plan. Start with `modelmesh workflow start --plan - --plan-only` to validate the graph and contracts, inspect resources, and compare routing strategies. Plan-only leaves project state, Git workspaces, and application files untouched. Codex quota reads are automatic and can be skipped with `--no-live-codex`. The existing `--preview` option initializes a project and its contract checkpoint for later resume. Use `modelmesh workflow stock --id <id>` for the bundled mock project. [Phase 5 product validation](PHASE5_PRODUCT_VALIDATION_REPORT.md)

Live project execution with worker tasks requires at least two eligible subscription agents. Eligibility uses official client account status, verified quota windows, and each task's context and reserve checks. If one agent qualifies, ModelMesh asks whether to continue with that agent and exits without staging new work. Pass `--allow-single-agent` to the start, resume, or project run command after consenting. During that invocation, the fallback remains on the selected provider. Zero eligible agents always blocks a live worker run. Local-only projects and deterministic mock workflows can run without subscription agents.

## Start with the stock demo

```powershell
npm ci
npm run build
node dist/cli/index.js project demo --id stock-local
node dist/cli/index.js project status --id stock-local
```

The response includes the integration workspace and final checkpoint. To browse the local app after acceptance passes, start its loopback server.

```powershell
$stock = node dist/cli/index.js project status --id stock-local | ConvertFrom-Json
node examples/stock/serve.mjs $stock.workspace
```

The example supplies fixed stock prices. The stock list and search use the REST API, and the watchlist stays in browser storage. To inspect a complete generated project plan with a real base commit, read the `plan` property returned by `project status`.

## Author a plan

| Project field | Purpose |
| --- | --- |
| `id`, `status` | Choose a unique ID. Start with `planned`. |
| `requirements`, `stack`, `architecture`, `acceptanceCriteria` | Capture the original task and the initiating agent's design decisions. |
| `workspace`, `baseCommit`, `baseFiles` | Name the existing checkout, its full commit hash, and any additional tracked files required in the integration checkout. |
| `contracts` | Supply initial documents with `path`, `kind`, and `content`. Paths are under `contracts/`. Use JSON for OpenAPI or JSON Schema. |
| `tasks` | List tasks and dependencies. See the fields below. |
| `checks` | List trusted, committed project acceptance scripts. Use workspace-relative `.mjs` entry points. |
| `strategy` | Set `mode`, `origin`, `maxConcurrent`, `providers`, and the per-task `routingPolicy`. Optional `minParallelBenefitMinutes` and `setupMinutes` shape the comparison. |

A provider profile declares `provider`, `billing`, `contextCapacityTokens` if known, per-window `tokensPerPercentagePoint` estimates, and `maxConcurrent`. Use `unknown` to let live routing use the detected billing mode. Declaring `subscription` still requires official account evidence. Declaring `api` excludes the profile from subscription routing. The router estimates quota reservations in percentage points using the configured conversion and persists them for each admitted attempt.

Every task declares `id`, `description`, `category`, `kind`, `dependencies`, `assignedAgent` (a preference or null), `relevantFiles` (read-only), `allowedPaths`, `expectedOutputs`, `contracts`, `contractVersion`, `estimates`, `acceptanceTests`, optional `checks`, `maxRetries`, and optional `timeoutMs`. The `estimates` object has `complexity`, `inputTokens`, `outputTokens`, and `estimatedMinutes`. Start each task at `pending` with contract version 1. A contract-dependent worker needs an upstream local planning task. Use `kind: local` for contract adoption, integration checks and validation. Workers can implement test modules called by committed check entry points. Explicitly declare any dependency from a task that reads a file written by another task.

```powershell
node dist/cli/index.js project validate --plan plan.json
node dist/cli/index.js project init --plan plan.json
node dist/cli/index.js project graph --id PROJECT_ID
node dist/cli/index.js project dry-run --id PROJECT_ID --live-codex
node dist/cli/index.js project run --id PROJECT_ID --live-codex --run-reviewed-code
```

Codex quota reads are opt-in. Claude quota is read from local subscription telemetry when present. Mock projects use the stock demo command. A live run with checks requires confirmation that the code is reviewed for execution. Check scripts can import worker output, so review that code before endorsing the run. Node applies filesystem and child-process restrictions. This is not a complete OS sandbox.

When a task is awaiting user execution, read its handover. Have the operator open only the staged directory in the official client, confirm billing and permissions, and review and save the actual result. The initiating agent imports the result against the attempt's session and task IDs. Run the project again to integrate and release dependent work.

```powershell
node dist/cli/index.js import --session SESSION_ID --task ATTEMPT_ID --result-file PATH_TO_JSON
node dist/cli/index.js project run --id PROJECT_ID --live-codex --run-reviewed-code
node dist/cli/index.js project check --id PROJECT_ID --run-reviewed-code
```

## Contract and failure workflows

A worker supplies a request with `id`, `requestingAgent`, `taskId`, `currentVersion`, `proposed` (a full replacement document), `reason`, `classification`, `affectedInterfaces`, and `affectedTasks`. Include regenerated shared files, such as TypeScript API types, in the optional `artifacts` array so the coordinator can validate and publish them in the same revision. The manager computes the impact from declared consumers and their descendants. If a change may be breaking, affected work pauses. Resolve in-flight affected handovers before approving. Approval commits the new authoritative version, refreshes affected tasks, and keeps unrelated verified checkpoints.

```powershell
node dist/cli/index.js project contracts --id PROJECT_ID
node dist/cli/index.js project change-request --id PROJECT_ID --request change.json
node dist/cli/index.js project change-approve --id PROJECT_ID --change CHANGE_ID --approve-breaking
node dist/cli/index.js project change-reject --id PROJECT_ID --change CHANGE_ID
node dist/cli/index.js project recover --id PROJECT_ID --task TASK_ID
node dist/cli/index.js project cancel --id PROJECT_ID
node dist/cli/index.js project cleanup --id PROJECT_ID
```

Use recovery for a corrected result within the task's retry limit. A new attempt has its own stage and preserves the previous candidate. Cancellation stops local work and closes pending ModelMesh handovers. Close an already open official client session in that client. Cleanup removes only clean, unmodified candidate worktrees and reports retained candidates, including ones with ignored toolchain links. The integration workspace and original source remain available.

## Worker protocol v1

An assignment combines task ID, objective, the staged workspace, owned paths, requirements, expected deliverables, authority version and SHA-256 hashes, acceptance criteria, timeout and stop conditions. Planning returns analysis with a read-only stage. Implementation requires a verified change and all nonempty named deliverables. A completed worker result qualifies the staged files for integration review. Project completion requires separate candidate and acceptance checks.

The ledger retains its existing lifecycle states. Outcome categories include `plan_only`, `missing_deliverables`, `incomplete`, `contract_violation`, `acceptance_failed`, `policy`, `quota`, `installation`, `timeout` and `cancelled`. Malformed or mismatched imports leave the pending handover available for correction. A bounded recovery carries a short action keyed to the prior failure, uses the current scoped authority and rechecks permissions and quota. Acceptance failures preserve earlier validated tasks.

## Reproduce the negative experiments

```powershell
node dist/cli/index.js project demo --id stock-mismatch --scenario contract-mismatch
node dist/cli/index.js project recover --id stock-mismatch --task backend
node dist/cli/index.js project demo --id stock-mismatch --scenario contract-mismatch --resume

node dist/cli/index.js project demo --id stock-quota --scenario quota-blocked
node dist/cli/index.js project status --id stock-quota
node dist/cli/index.js project demo --id stock-quota --scenario quota-failover --resume
```

The deliberately mismatched backend fails its OpenAPI check before integration. The corrected retry passes. The quota-blocked scenario has no permitted slot after simulated exhaustion. The separately launched resume makes the alternate simulated provider available. It reassigns pending work and preserves previously accepted checkpoints. See [Phase 3 report](PHASE3_COORDINATION_REPORT.md) for measured results.
