# ModelMesh

ModelMesh is a local, subscription-only orchestration tool for eligible Codex and Claude Code users. Its installed skills turn a development request into a quota-aware plan, assign isolated work and integrate verified artifacts. Coordination and its SQLite history run locally.

```mermaid
flowchart LR
  A[Initiating agent] --> M[ModelMesh]
  M --> S[(Session history)]
  M --> W[Task package and staged files]
  W --> U[User opens official worker client]
  U --> R[Reviewed result]
  R --> M
```

## Installation

The local prerelease bundles one shared runtime and separate Codex and Claude Code skill archives. See the [offline installer and maintenance guide](docs/INSTALL.md). To work from the development checkout:

Install Node.js 24 or newer, npm and Git. From the repository root, run these commands in PowerShell, Bash or Zsh.

```sh
npm ci
npm run build
node dist/cli/index.js doctor
node dist/cli/index.js demo --mock
```

Use `npm link` from the root if you want a `modelmesh` command on your npm global PATH. The examples below use that command. Without linking, substitute `node dist/cli/index.js` from the repository root or run the built script by its absolute path.

**Windows PowerShell.** If your execution policy blocks npm's PowerShell wrapper, use `npm.cmd ci` and `npm.cmd run build`. Add provider launchers to the Windows PATH. Use native provider installations when possible. Native Windows, WSL and other Unix environments use their own executables and sign-in state. Run ModelMesh in the same environment as the clients you want it to detect.

**Linux and macOS.** Install the official provider tools if you want real handovers. Ensure `command -v node git codex claude` reports the tools you expect. Use an absolute state directory on a local disk if you initiate from multiple projects.

| Provider | Execution | Authentication and quota |
| --- | --- | --- |
| OpenAI Codex | Official-client handover or one explicitly approved local turn | Official sign-in and verified quota checks for the experimental local path. |
| Anthropic Claude Code | User opens the official Claude Code client | Official login probe and optional local status-line telemetry. |
| Mock | Automated, deterministic | Test-only identity and optional quota data. |

Install and sign in through the official clients. Review the account and billing mode in the client before a real model turn. The ModelMesh runtime does not set up credentials or route requests using a paid API. [Codex installation](https://github.com/openai/codex) · [Claude Code installation](https://code.claude.com/docs/en/quickstart) · [Provider compatibility](docs/PROVIDER_COMPATIBILITY.md)

## Install the skills

```sh
node dist/cli/index.js skills install
node dist/cli/index.js skills status
node dist/cli/index.js skills install --scope user --approve-user
node dist/cli/index.js skills update --scope user --approve-user
node dist/cli/index.js skills uninstall --scope user --approve-user
```

Project installation is the default. Use `--provider codex` or `--provider claude` to manage one skill. Both skills point to the same built runtime. Installation manages its own skill file and preserves existing settings and edited skills.

In Codex, try **Use $modelmesh-delegate to build a stock observation demo with mock workers.** In Claude Code, use `/modelmesh-delegate` with the same request. The initiating agent can submit a structured plan through standard input and report the outcome, so no user-authored task files are required. Native skill recognition and shell permissions depend on the client and session. [Codex skill locations](https://learn.chatgpt.com/docs/build-skills) · [Claude Code skill locations](https://code.claude.com/docs/en/skills) · [Phase 5 validation](docs/PHASE5_PRODUCT_VALIDATION_REPORT.md)

## Commands

| Command | Behavior |
| --- | --- |
| `modelmesh doctor [--no-live-codex] [--project ID] [--export NEW_FILE]` | Show skill/runtime compatibility, provider and quota evidence, and optional project recovery. An export contains allowlisted local diagnostics. |
| `modelmesh agents [--no-live-codex]` | List authenticated accounts, detected billing, plan names where exposed, and subscription routing prerequisites. |
| `modelmesh workflow` | Inspect providers and quota, submit plans, run the stock demo and summarize assignments, manual steps and acceptance. |
| `modelmesh workflow start --plan FILE --plan-only` | Inspect resources, validate the plan, and compare strategies without creating project files or staging tasks. |
| `modelmesh run --agent codex --task "Create a TypeScript calculator" --allow src/calculator.ts --allow-single-agent` | Stage an explicitly approved standalone implementation after subscription and quota checks. Repeat `--allow` for additional owned deliverables. |
| `modelmesh delegate --from codex --to claude --task-file task.json --dry-run` | Validate a task without staging. Live delegation requires a structured execution contract and two eligible subscriptions above reserve. |
| `modelmesh import --session SESSION_ID --task TASK_ID --result-file worker-result.json` | Validate the user-supplied report and independently check staged files. |
| `modelmesh status --session SESSION_ID` | Read task results, transitions, durations, errors and acceptance checks. |
| `modelmesh cancel --session SESSION_ID --task TASK_ID` | Cancel local work or close a pending handover. Close a native worker session from its own client. |
| `modelmesh quota` | Show known availability. Add `--live-codex` for an account read, `--claude-status-file FILE` for a user capture, or `--fixture FILE` for an array of local quota snapshots. |
| `modelmesh setup-claude-statusline` | Add the native status-line configuration to the user's Claude profile. Existing status lines and unrelated settings are preserved. |
| `modelmesh route --request FILE --live-codex` | Recommend keeping, delegating or deferring a task. Add `--simulate-claude FILE` for an explicitly labelled what-if plan. |
| `modelmesh project` | Validate and dry-run a project graph, run isolated work, inspect contracts, or recover a task. |
| `modelmesh demo --mock` | Run both calculator directions with mock providers and record acceptance results. |
| `modelmesh poc --direction codex-to-claude` | Create the forward calculator package in a fresh workspace. Use `claude-to-codex` for the reverse. |
| `modelmesh poc verify --session SESSION_ID --task TASK_ID --run-reviewed-code` | Run acceptance checks against a completed, reviewed staged calculator and record the result. |

Set `MODELMESH_HOME` to share a state directory across initiating projects. By default ModelMesh uses `.modelmesh` in the current directory. The commands return JSON. Dispatch failures, timeouts, quota or policy blocks and failed acceptance checks produce a nonzero exit. A successful handover preparation can return `awaiting_user_execution`.

Live projects with worker tasks require two eligible subscription agents. If exactly one qualifies, ModelMesh asks for consent before staging work. Rerun with `--allow-single-agent` only after approving the fallback. API-billed, free, third-party and unverified accounts are excluded. ModelMesh never switches to API billing. [Project workflow](docs/PROJECTS.md)

Diagnostics automatically read Codex account and subscription quota metadata. Use `--no-live-codex` to skip the quota read. Claude account detection uses the official authentication status and reads context and quota from existing status-line samples. Missing billing or tier details are reported as unknown. [Provider compatibility](docs/PROVIDER_COMPATIBILITY.md)

## Task file

Use new IDs for each task and session. Relative `workspace` values start at the initiating directory. `allowedPaths` lists exact relative files using forward slashes. It doubles as the context allowlist for a reviewer, whose edits are rejected. A child assignment requires `parentTaskId` for a completed orchestrator task in its session and depth 1. `dependencies` also refer to completed tasks in the same session. `--from` is a declared origin.

```json
{
  "id": "calculator-001",
  "sessionId": "calculator-session-001",
  "origin": "codex",
  "target": "claude",
  "mode": "worker",
  "type": "implementation",
  "title": "Implement calculator operations",
  "description": "Create typed exports add, subtract, multiply and divide.",
  "requirements": ["Throw RangeError on division by zero."],
  "workspace": "./examples/calculator",
  "allowedPaths": ["src/calculator.ts"],
  "dependencies": [],
  "acceptanceCriteria": ["All four operations work.", "Zero divisors are rejected."],
  "timeoutMs": 180000,
  "maxRetries": 0,
  "delegationDepth": 0,
  "createdAt": "2026-12-12T00:00:00.000Z"
}
```

Valid task types are `implementation`, `review`, `analysis`, `testing` and `documentation`. Set a valid UTC `createdAt` for each submission. Edit `.modelmesh/config.json` to set `sessionTaskLimit` between 1 and 100. The defaults use 12 tasks per session. The launched runner stops timed-out local attempts and retries only eligible process failures which left the stage untouched. For a manual handover, timing and provider cancellation remain with the user-operated client.

## Live quota telemetry

Run `modelmesh setup-claude-statusline` once to add the collector if your Claude profile has no status line. The installer backs up existing settings and points to the built collector, so keep the CLI build at that path. The collector writes only normalized quota and context fields to the `modelmesh` directory inside your Claude profile. If you already use a custom status line, integrate the collector with your existing script or load it in a dedicated validation session using Claude's `--settings` flag. The installer preserves an existing custom command.

Run `modelmesh quota --live-codex` to query Codex and show the most recent Claude observation. Claude publishes eligible subscription limits only after a model response. The command retains observation timestamps, identifies older Claude captures, and leaves missing usage fields unknown. Context percentages have the meaning reported by Claude's native client and can use its auto-compact window as the denominator. [Claude Code status-line documentation](https://code.claude.com/docs/en/statusline) · [Live validation report](docs/LIVE_VALIDATION_REPORT.md)

## Calculator workflow

1. Run `modelmesh demo --mock`. Note the two session IDs and view their task and acceptance history with `modelmesh status`.
2. For a live trial, sign in to the initiating provider and ask it to prepare calculator requirements with its skill. Alternatively, run `modelmesh poc --direction codex-to-claude` or `modelmesh poc --direction claude-to-codex` to use the bundled brief. The two directions create separate workspaces.
3. Read the returned handover. Open only its `workspace` in the target client. Confirm billing and permissions, then submit the generated requirements. This native step uses the client's applicable subscription quota or billing. Close the worker session after reviewing the result and save the actual worker JSON to the path in the handover.
4. Import the result. In the initiating client, review the staged implementation and the calculated file list. Run `modelmesh poc verify --session SESSION_ID --task TASK_ID --run-reviewed-code` when you are ready to execute the code locally. This uses Node's filesystem and process restrictions and records pass or fail in the session. Review and copy desired files into your project yourself.

## Testing and limits

Run `npm test` and `npm run typecheck`. Automated tests exercise mocked and synthetic CLI outputs and consume no provider quota. The live trial is user-mediated and opt-in. Report a real trial as complete only after real output, import, review and acceptance checks.

The CLI stages text files in a temporary directory outside the source checkout. Complete the import before your system cleans temporary files. Keep native permission controls enabled and review staged data before submitting it. For provider policy, telemetry and security limits, see [Provider compatibility](docs/PROVIDER_COMPATIBILITY.md), [Security](docs/SECURITY.md), and the [Phase 1 report](docs/PHASE1_REPORT.md).

## Project coordination demo

Run `node dist/cli/index.js project demo --id stock-local` after building. Two deterministic mock workers build an isolated Stock Observation app after the shared contract is established. Use `project status --id stock-local` to see task intervals, reservations, the acceptance result and the integration workspace. [Project authoring and commands](docs/PROJECTS.md) · [Phase 3 results](docs/PHASE3_COORDINATION_REPORT.md)

## Performance and benchmarks

Inspect attempt history with `modelmesh performance history` and capability estimates with `modelmesh performance profiles --kind real`. Run a reproducible offline comparison with `modelmesh benchmark run --seed 42 --repetitions 2 --json results.json --markdown results.md`. The report describes the remaining live validation and the user-mediated benchmark workflow. [Phase 4 performance report](docs/PHASE4_PERFORMANCE_REPORT.md)

## Roadmap

Project routing now combines quota windows, context fit, task estimates, history and handover cost across dependency-aware allocations. The coordinator stages and verifies the selected work. Later work can improve quota calibration, add permitted native approval handling, and strengthen isolation and recovery. [Routing](docs/ROUTING.md) · [Architecture](docs/ARCHITECTURE.md)
