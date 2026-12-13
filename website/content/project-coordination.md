## Define dependencies and contracts

Write the expected outputs, exact file ownership and acceptance checks against a committed Git baseline. Stage a shared contract before workers rely on it. ModelMesh records the authority version and per-file hashes for each wave.

## Execute independent tasks

Dependency-ready tasks can be staged in parallel if the quota allocation allows it. Work packets identify allowed files, required artifacts and stop conditions. In the supported alpha flow, you open each packet in the official client with native permissions and report its structured result.

## Verify and integrate

The coordinator checks task identity, result artifacts, ownership and contract hashes. A reviewed Git candidate runs applicable syntax and acceptance checks in isolation. Accepted changes advance the dedicated integration branch. Failed tasks can be restaged against the current validated checkpoint with their updated contract and acceptance criteria.

[Worker recovery](/docs/worker-recovery) · [Technical evidence](/evidence)
