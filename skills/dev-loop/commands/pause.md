# Dev Loop Command: /dev-loop pause

## Metadata

- id: `dev-loop-command-pause`
- version: 1
- owner: Orchestrator
- scope: behavior of the pausing command `/dev-loop pause`
- required: `../references/state-schema.md`, `../references/state-machine.md`, `../references/git-lifecycle.md`
- references: `index.md`, `../roles/orchestrator.md`
- related: none
- status: approved

Preconditions: status RUNNING or GATE. Otherwise reject with a reason. Shared command
rules and notification formats — `index.md`.

1. Event PAUSE_REQUEST.
2. Do not launch new tasks.
3. To active agents — a stop signal: finish the current step, commit WIP, stop. Stop
   timeout 2 minutes (configurable) → forced stop, event FORCED_STOP. Worktrees and
   uncommitted changes are preserved.
4. Check: no pending Git operations, worktrees match state.yaml.
5. Do not mutate task statuses. `paused_from` = current status.
6. Status PAUSED, event PAUSED, notification: stopped tasks, preserved worktrees.
