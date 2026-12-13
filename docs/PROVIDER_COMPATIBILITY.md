# Provider compatibility

ModelMesh is an independent, subscription-only product. An installed and authenticated client may still be ineligible for subscription routing. ModelMesh keeps API-billed, free, third-party and unverified accounts outside production execution and never switches billing modes. Cross-provider execution requires at least two eligible subscriptions. Use plan-only or obtain explicit consent for one eligible agent.

## Account and billing detection

ModelMesh uses `codex login status` and the App Server's `account/read` with token refresh disabled. It uses `claude auth status` for Claude Code. A recognized paid plan can establish subscription billing when the official client identifies it as the active account. A generic OAuth token yields unknown billing and tier. API credentials, free plans, and known cloud-provider accounts remain outside subscription routing. If a credential or endpoint environment override makes the active account ambiguous, ModelMesh reports it as unknown. It keeps credential values out of the diagnostic environment and discards personal fields from status output. [Codex account protocol](https://learn.chatgpt.com/docs/app-server) · [Claude CLI authentication commands](https://code.claude.com/docs/en/cli-reference)

`--live-codex` opts in to read-only quota metadata. Claude quota and context can come from its existing native status-line cache. Cache age is reported independently from billing, and simulated or stale observations cannot qualify as live quota. The Codex account endpoint does not provide the context capacity of a future worker session. A supplied plan capacity can be used for routing and remains an estimate. None of these diagnostics start a model turn. [Claude status-line fields](https://code.claude.com/docs/en/statusline)

The table records the Phase 1 Windows baseline. Phase 5 verified newer local client versions, the installed skill locations, one explicitly approved Codex skill turn, and the current execution policy. [Phase 5 validation](PHASE5_PRODUCT_VALIDATION_REPORT.md)

| Component | Local observation |
| --- | --- |
| Node.js | v26.13.1 |
| npm | 11.20.0 |
| Git | 2.56.1.windows.1 |
| Codex | 0.174.0-alpha.17, native executable packaged with Codex Desktop. `codex --help`, `codex exec --help`, `codex login --help` and `codex app-server --help` worked. `codex login status` reported ChatGPT sign-in. Plan, entitlement and ability to run a turn were unverified. |
| Claude Code | Absent from the initial PATH. The official npm package was then installed in an isolated prefix and put on PATH for a diagnostic subprocess only. Version 2.1.346 reported no sign-in. `claude --help` and `claude auth --help` confirmed the documented print, structured-output, permission and login-status interfaces. |

## OpenAI Codex

Current diagnostics use the official `login status` and App Server `account/read` without forcing a refresh. The App Server's active provider takes precedence over the sign-in probe. Recognized tiers and billing are reported separately. A tier with ambiguous billing remains ineligible for subscription routing. Rate limits are read through `account/rateLimits/read`. Model picker metadata alone does not establish context capacity. [App Server](https://learn.chatgpt.com/docs/app-server)

- The published CLI supports `codex login status`, ChatGPT sign-in and API-key sign-in. `codex exec --json` streams JSONL and supports `--output-schema` and native sandbox modes. It generally reuses saved CLI authentication. The installed prerelease also advertised `--ephemeral`, `--ignore-user-config` and a repository-check override. [Authentication](https://developers.openai.com/codex/auth/) · [Non-interactive mode](https://developers.openai.com/codex/noninteractive/)
- OpenAI documents ChatGPT-managed authentication for specific trusted CI use, and advises against that CI credential workflow for public or open-source repositories. This does not establish permission for every plan, customer or commercial subscription orchestration use. Phase 1 ships the direct-user workflow: the user opens the official client, selects their own account and permissions, and imports the result. ModelMesh performs no model invocation and configures no billing fallback. [Non-interactive authentication](https://learn.chatgpt.com/docs/non-interactive-mode) · [Codex with a ChatGPT plan](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) · [Terms of Use](https://openai.com/policies/terms-of-use/)
- App Server documents stdio JSONL, `initialize` / `initialized`, `turn/interrupt` and `account/rateLimits/read`. Phase 1 optionally uses only initialization and the read call. The client identifies itself as ModelMesh, leaves authentication with Codex and maps primary/secondary windows by bucket. The Windows account query returned verified 5-hour and 7-day windows with reset timestamps. CLI version, errors and missing data can affect availability. [App Server](https://developers.openai.com/codex/app-server/)

## Anthropic Claude Code

Current diagnostics use `claude auth status` and discard identity fields. An OAuth token alone leaves billing and tier unknown. Only explicit subscription evidence can qualify this client for subscription routing. Previously captured status-line quota and context retain their timestamps and provenance. Neither a missing subscription window nor an estimated session cost determines API billing. [Claude CLI reference](https://code.claude.com/docs/en/cli-reference) · [Status line telemetry](https://code.claude.com/docs/en/statusline)

- `claude auth status` is documented as JSON by default. The CLI documents exit 0 for logged in and 1 otherwise, and auth modes including `claude.ai`, API key and third-party providers. The adapter discards identifying fields and reports only recognized status and method. CLI supports `-p` with structured output, along with its own permission modes. [CLI reference](https://code.claude.com/docs/en/cli-reference)
- Anthropic restricts third-party products from routing requests on behalf of users using Free, Pro, Max or Ultra credentials. Console sign-in and supported cloud providers have separate billing. The user opens the unmodified official client directly and keeps control of sign-in and permissions. [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) · [Authentication](https://code.claude.com/docs/en/authentication)
- The official interactive status-line payload can expose `rate_limits.five_hour` and `rate_limits.seven_day` for eligible accounts after a response. ModelMesh can parse a user-supplied capture via `quota --claude-status-file`. It leaves status-line configuration to the user and reports unknown if fields are missing. [Status line](https://code.claude.com/docs/en/statusline)

Default handovers leave permission prompts, execution and cancellation with the native client. The Phase 5 local Codex path requires explicit approval for each invocation and uses the native sandbox with verified subscription reserves and paid credits unavailable. ModelMesh owns the state and cancellation of its handovers and the lifecycle of subprocesses it starts. [Phase 5 provider execution and billing](PHASE5_PRODUCT_VALIDATION_REPORT.md#provider-execution-and-billing)

| Provider | Skill discovery | Subscription routing | Subscription automation |
| --- | --- | --- | --- |
| Codex | User or project `.agents/skills` | Official account and rate windows, with context either observed or explicitly estimated for routing | Exception for one locally approved native turn subject to its stricter guards. General commercial permission remains unresolved. |
| Claude Code | User or project `.claude/skills` | Explicit eligible official account and fresh status-line quota/context when available | User-mediated in the official native client. Automatic third-party subscription execution is unavailable. |
