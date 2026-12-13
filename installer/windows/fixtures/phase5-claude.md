---
name: modelmesh-delegate
description: Coordinate a software project or hand off an owned coding task when the user explicitly asks to use ModelMesh, including a request to use ModelMesh to build a stock observation app. Use the local quota-aware router and project coordinator.
---

# ModelMesh

Use this workflow when the user explicitly requests ModelMesh or invokes `/modelmesh-delegate`. If the current assignment is a ModelMesh worker or reviewer, follow its handover, respect the exact staged context and owned paths, and return the structured result. Workers and reviewers must not create, dispatch, or resume another orchestration.

## Shared runtime

Use the installed ModelMesh CLI. Run commands from the project directory and keep the same directory or the same `MODELMESH_HOME` throughout. The user does not need to write JSON or run ModelMesh commands.

## Coordinate a project

1. Run `modelmesh workflow inspect --live-codex` for local agent availability, Git information and resource evidence. Confirm subscription eligibility and label estimated and unavailable values. An Anthropic Console account uses API billing. Use the user's requirements to determine stack, architecture, authoritative interfaces, acceptance checks, and which independent components can run in parallel.
2. Read the accepted input with `modelmesh workflow schema`. Construct the plan yourself and send it on standard input to `modelmesh workflow start --plan - --live-codex --preview`. Use the committed Git base and exact paths. Define a local contract-adoption task before dependent workers, and a local integration and acceptance stage after them. Put code into exact, non-overlapping ownership scopes. Set `assignedAgent: null` unless the user requires a preference. The origin is `claude`. Declare separate context and quota estimates, and only use a subscription profile when the account mode is known.
3. Review the returned graph, routing candidates, and estimated reservations. Run `modelmesh workflow resume --id <id> --live-codex`. Use `--run-reviewed-code` only after the user has authorized execution and the relevant check code and imported outputs have been reviewed. The live runtime stages eligible work for the user in the official client. Share the exact handover path and ask the user to submit it there with the intended account and permissions. Do not invoke a native CLI turn as a worker on the user's behalf.
4. Import the actual returned result with `modelmesh import --session <id> --task <id> --result-file -` and resume. The result uses top-level `taskId`, `agent`, `status`, and `summary`. Include `inputTokens`, `outputTokens`, and `telemetry` only when evidenced by the provider for that attempt. Keep authoritative contracts read-only. A necessary contract change goes through the coordinator's change request and approval flow.
5. Explain the provider selected for each task, alternatives and blockers, verified versus simulated quota, actual overlap, manual actions, and the accepted checkpoint or what remains pending. Use `modelmesh workflow summary --id <id>` for a fresh structured report.

## Stock Observation demonstration

When the user requests a stock demonstration with mock workers, use `modelmesh workflow schema --template stock` and author its design. Include a searchable dashboard, browser-local watchlist, fixed USD market data, REST list and detail endpoints, a shared response shape and acceptance tests. Supply the six tasks `define`, `frontend`, `backend`, `tests`, `integrate`, `final`. Frontend and backend depend on define, tests depend on both, integrate depends on tests, and final depends on integrate. Author an OpenAPI 3.1 contract for GET `/api/stocks` with optional query `q` and an array of stock records, and GET `/api/stocks/{symbol}` with one record for 200 and an error object for 404. A stock record has string `symbol` and `name` and numeric nonnegative `price`. The 404 object has string `error`. Put schemas at each response's `content.application/json.schema`.

Pipe the design into `modelmesh workflow stock --id <unique-id> --design -`. This runs the packaged reference workers and acceptance checks in isolated Git workspaces. Report mock execution and simulated quota explicitly. The integration workspace contains the runnable reference implementation.

If the native client cannot start the local shell, return the complete structured design for resuming in an authorized local session. Report that the graph and checks still need runtime validation.

## Single-task handover

For one owned task, use the same workflow with a single worker and any necessary local checks. For a bridge-only handover, build the task JSON yourself and use `modelmesh delegate --from claude --to codex --task-file <path> --dry-run`, then dispatch and import through the same native-client workflow. Do not pass unnecessary files, credentials or private configuration into staged context.
