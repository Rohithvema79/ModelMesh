# Subscription-only routing

ModelMesh now advises whether to keep a task with its originating provider, delegate it, or defer it. The planner is pure TypeScript. Its inputs are a task estimate, provider profiles, quota observations, recent local task history and the evaluation clock. The route command returns JSON and starts no model turn. Actual handovers still use the explicit provider commands and existing permission requirements.

## Usage

After building, run the bundled what-if scenario from the repository root.

```powershell
node dist/cli/index.js route --request examples/routing/calculator.route.json --live-codex --simulate-claude examples/routing/claude.subscription.fixture.json
```

This is a **simulation** with a real, read-only Codex quota observation and simulated Claude subscription data. The example assumes a Claude subscription for the what-if case. For a live plan, set each profile's billing honestly, use `api` for an Anthropic Console account, and omit `--simulate-claude`. Codex's account query is opt-in via `--live-codex`. Without a fresh Codex observation, the planner cannot verify its eligibility.

The request provides an origin, task type, complexity, estimated input/output tokens and duration, one profile per provider, and optional policy overrides. Each profile declares billing, context capacity if known, and an estimated number of tokens per quota percentage point for each window. It can also declare a model and supported task types. The quota calibrations in the example are illustrative planning assumptions. They are not OpenAI or Anthropic billing formulas.

## Telemetry normalization

| Input | Common representation |
| --- | --- |
| Claude `rate_limits.five_hour.used_percentage` and `resets_at` | 300-minute window with used percentage, remaining percentage and ISO UTC reset |
| Claude `rate_limits.seven_day.used_percentage` and `resets_at` | 10,080-minute window with the same fields |
| Claude `context_window.context_window_size`, `used_percentage`, `remaining_percentage` | Capacity in tokens and the two status-line percentages, with a separate observation timestamp |
| Codex App Server bucket, `usedPercent`, `windowDurationMins`, `resetsAt` | Windows selected by the reported duration. The router prefers the `codex` account bucket and will not combine multiple unrelated buckets. |

Remaining quota is 100 minus a valid reported usage percentage. Reset values are Unix seconds and are converted to ISO UTC. Missing fields stay null. A reset by itself does not imply any remaining allowance. On expiry, quota display omits that window and the planner rejects it until a new observation arrives. A partial candidate can route only when both required windows are complete and trusted. The shared freshness rule defaults to 15 minutes, rejects future observations, and keeps the original observation timestamp.

Claude startup callbacks preserve the previous observation. A newer callback with evidence of a model response and no subscription windows replaces it with unknown subscription quota. A workable context view does not establish subscription entitlement. Context percentages are kept as Claude displays them. They can use the auto-compact limit as their denominator. The planner's context capacity check assumes a fresh worker session and uses token capacity separately. Claude gateway spend limits, API credits and API cost data are excluded from subscription windows. [Claude Code status line](https://code.claude.com/docs/en/statusline#rate-limit-usage) · [Codex App Server](https://learn.chatgpt.com/docs/app-server)

### Observation provenance

- `provider` marks the official App Server response or local native status-line callback. Historical cache records without provenance and explicitly supplied raw status-line files are unverified for planning. This local metadata is not cryptographic attestation.
- `simulated` marks fixtures. The router accepts their estimated confidence only in an explicitly requested simulation. Fixtures are never written by the dedicated simulation loader to the provider cache or added to execution history. A simulation remains advisory even when it includes real Codex observations.
- The bundled fixture has `rebase: true` to retain the original intervals to reset while setting the simulated observation time to the test clock. Fixed-time fixtures exercise expiry and incomplete fields without rebasing.

## Deterministic algorithm

1. **Estimate demand.** Start with supplied tokens and duration, scaled by 0.85 for low complexity, 1.0 for medium and 1.35 for high. For comparable completed local tasks, take the median of up to the latest 20 same-type records per provider. Calibrate token and duration estimates independently using positive measurements. Clamp each historical median to 0.5–2 times the initial estimate and give it a weight of `min(0.6, n / (n + 4))`. Missing measurements leave the estimate unchanged. Add handover tokens and time only to a different provider.
2. **Check eligibility.** Require subscription billing, compatible task type if specified, trusted and fresh telemetry, and separate nonexpired 5-hour and weekly windows. Both projected balances must meet their configured reserves. Each projected deduction equals estimated tokens divided by that provider and window's assumed tokens per percentage point. For context, enforce the configured reserve against the declared or fresh same-model capacity, using the lower when both exist. The required token budget is the larger of the original estimate with handover and the calibrated estimate with handover.
3. **Score eligible candidates.** For each window, divide expected consumption by the allowance above its reserve. Weight this pressure from 0.25 near reset to 1.0 when the full window remains. The score is estimated minutes plus 30 times the larger window pressure, plus 4 when using simulated data. The lower score wins. The coefficients express a planning preference, not a prediction of actual runtime.
4. **Require a meaningful benefit.** Keep the origin when a delegate's improvement is less than the larger of three score-minutes and 10% of the origin score by default. A blocked origin can delegate to an eligible option because that enables work. Ties among delegates use provider ID order. Defer when no candidate is eligible. When reserves are the only obstacle, report the next time to refresh after the applicable resets. Do not infer that the reset will replenish any amount.

The decision includes provenance, observation age, reasons for exclusion, context fit, both reserve projections, historical sample counts and expected handover overhead.

## Validation results

Windows testing on December 12, 2026 passed build and type checking. All 77 existing tests and 20 new offline tests passed on Node 26.13.1 and Node 24.24.0. The opt-in read-only Codex integration also passed, bringing the Node 26 total to 98.

```powershell
npm test
$env:MODELMESH_TEST_LIVE_CODEX = '1'
npm test
Remove-Item Env:MODELMESH_TEST_LIVE_CODEX
```

The mixed CLI check selected **keep Codex**. It used Codex readings of 81% remaining in the 5-hour window and 97% for the week, with respective resets at 15:45:20 IST on December 12 and 10:45:20 IST on December 19. The Claude inputs were simulated at 76.5% and 58.8%, with estimated confidence. A separate live plan with the Claude profile set to API excluded it and kept Codex. The live Codex query used account metadata only. No Claude API credits or provider model turns were consumed by these checks.

## Remaining limits

Live Claude subscription validation is postponed because the current account is a Console API account. Fixture tests show parser and planner behavior. Codex account reads remain opt-in and the standalone planner remains advisory. Phase 3 adds project-level allocation, quota reservation and DAG execution. Phase 4 adds scoped historical forecasts, uncertainty and measured overhead when enough attributable observations exist. Shared reservations across separate projects and automatic model-capacity discovery remain future work. Recheck observations because unrelated sessions can consume the same allowance. [Phase 3 coordination](PHASE3_COORDINATION_REPORT.md) · [Phase 4 performance report](PHASE4_PERFORMANCE_REPORT.md)
## Phase 6 orchestration reserve

For live project routing, deduct an additional 3 percentage points from the initiating agent's verified five-hour window and 2 points from its verified weekly window. This planning buffer covers requirements, decomposition, architecture, contracts, coordination, integration, debugging and final validation. Existing worker forecasts and the configured minimum reserves (default 15% and 20%) still apply. The planner does not count the buffer as measured consumption or write a modified snapshot back to provider history. The runner refreshes observations before each scheduling wave. If no permitted execution remains, resume from the saved checkpoint when eligible quota returns. A handover does not transfer control of the initiating agent.

