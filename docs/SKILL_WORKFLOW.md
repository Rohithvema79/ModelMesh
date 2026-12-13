# ModelMesh workflow reference

ModelMesh uses eligible coding subscriptions. Both provider accounts must qualify for cross-provider execution. Use plan-only while eligibility is unresolved. A Console or API account, a free account, a third-party account and unknown billing are ineligible. Obtain explicit approval to use a single eligible agent.

## Plan, hand over and resume

- Run `modelmesh workflow inspect` and use the JSON schema from `modelmesh workflow schema`. Keep the initiating directory (or `MODELMESH_HOME`) fixed. Build the plan for the user's committed Git base and identify the requirements, architecture, exact file ownership and acceptance checks. Place a contract-adoption task before dependent workers. Keep one authority version for a wave.
- Use `modelmesh workflow start --plan - --plan-only` with the authored plan on stdin. Report provider availability, billing evidence, confidence, reset windows, reserves, context and dependencies. Run the same command without `--plan-only` to stage approved work, or `modelmesh workflow resume --id ID` for an existing project.
- Open each returned work packet in the official client with the intended eligible subscription and paid fallback unavailable. Use a fresh session in the supplied workspace. Keep native prompts enabled and report permission or quota blocks. API credits are excluded even if separately available.
- The worker may modify only the exact owned files. Follow `requirements.md`, verify the authority version and hash, implement the required artifacts, and report actual results. Stop before changes outside the assigned paths, a contract break, credential requests or any unapproved tool use. Never dispatch another worker from a worker or reviewer assignment. Use a contract change request if the interface needs to change.
- Return JSON with `taskId`, `agent`, `status` and `summary`. Include provider usage and timing only when observed for that attempt. Run `modelmesh import --session SESSION --task TASK --result-file -` and resume from the initiating directory. Use `modelmesh project recover --id ID --task TASK` for a bounded repair after inspecting the failure. A worker summary does not replace artifact and acceptance checks. Use `modelmesh workflow summary --id ID` to view the final or paused checkpoint.
- Read and review executable acceptance code and staged changes first, then use `--run-reviewed-code` only with user authorization. ModelMesh verifies and integrates allowed changes into a separate Git workspace. The initiating checkout does not receive those changes automatically.

## Offline stock demonstration

Only use this workflow when the user asks for a stock demo with mock workers. Get its schema with `modelmesh workflow schema --template stock`. Author requirements and acceptance criteria for a searchable dashboard, browser-local watchlist and fixed USD data. Include six tasks named `define`, `frontend`, `backend`, `tests`, `integrate` and `final`. Start both workers after define, then run the dependent tests, integrate and final tasks. Define OpenAPI 3.1 schemas for `GET /api/stocks` (optional `q`) and `GET /api/stocks/{symbol}` (200 stock, 404 error). A stock has string `symbol` and `name` and nonnegative numeric `price`. Run `modelmesh workflow stock --id ID --design -` with the design on stdin. Report simulated quota and mock execution.

If the native client cannot start a shell, return the structured plan for use in an authorized local session. Record which steps remain unverified.
