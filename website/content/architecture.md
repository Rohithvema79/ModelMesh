## Local execution path

1. The initiating skill sends a structured plan to the local ModelMesh CLI.
2. The [routing engine](/docs/routing) scores eligible workers and reserves capacity per provider and time window.
3. The [coordinator](/docs/project-coordination) selects dependency-ready tasks, stages approved context and prepares user-mediated handovers.
4. The user opens the staged assignments in official clients and imports their structured results.
5. ModelMesh validates staged results and advances a dedicated Git integration branch after review and acceptance.

## State and isolation

SQLite is authoritative for local history and transitions. The coordinator holds a project lease while scheduling and verification run. Task state captures execution, validated outcomes and recovery. Generated session views can be refreshed from the saved database.

Each worker operates in an isolated staged workspace with scoped ownership. Integration candidates use separate Git worktrees. This keeps the originating checkout separate from validated project changes and allows work to resume from a checkpoint. [Local security boundaries](/security)
