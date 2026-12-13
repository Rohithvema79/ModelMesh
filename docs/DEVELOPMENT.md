# ModelMesh development

Use Node.js 24 or later and Git. Run `npm ci`, `npm run typecheck`, `npm test`, `npm run release` and `npm run release:verify`. The test suite uses offline provider fixtures by default. The live quota-only test is separately opt-in. Release generation needs the locked production packages in the npm cache; clean installation uses bundled dependencies offline.

Routing builds eligible profiles from official account and quota observations, then evaluates the five-hour and weekly windows, context, reserves, forecast and handover overhead. The project allocator compares deterministic schedules and gives the initiating agent extra quota headroom. Performance history preserves the provenance of observations, so fixtures cannot train live quota forecasts. [Routing reference](ROUTING.md)

The coordinator validates worker input, prepares an isolated stage, verifies the output against worker protocol v1 and delegates integration to Git-backed project checkpoints. Project acceptance can run reviewed checks against an authoritative OpenAPI or JSON Schema contract. A bounded repair can restage one task and retain already validated checkpoints. ModelMesh records attempt outcomes separately from lifecycle states. [Project reference](PROJECTS.md)

Each local provider implements the same detection, auth, account, capabilities, quota and execution interfaces. Production execution paths accept only verified subscription eligibility. The documented account probe and your explicitly authorized native-client flow are the boundary for provider usage. [Provider compatibility](PROVIDER_COMPATIBILITY.md)

Build the runtime and two platform skills from this repository with the local release script. Runtime and skill packages share a semantic version and protocol v1. The versioned installer slots keep project state format v1 and its additive SQLite tables separate from application files. Use a format or protocol bump and an explicit migration if a change breaks compatibility. Future releases must preserve the subscription-only policy and allow safe rollback without losing project history.
