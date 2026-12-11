# Dev Loop Command: /dev-loop pause

## Metadata

- id: `dev-loop-command-pause`
- version: 3
- owner: Orchestrator
- scope: behavior of the pausing command `/dev-loop pause`
- required: `../references/state-schema.md`, `../references/state-machine.md`, `../references/git-lifecycle.md`
- references: `index.md`, `../roles/orchestrator.md`
- related: none
- status: approved

Preconditions: status RUNNING or GATE, or an active batch in status RUNNING.
Otherwise reject with a reason. Shared command rules and notification formats —
`index.md`.

1. Event PAUSE_REQUEST.
2. Do not launch new tasks. To active agents — a stop signal: finish the current step,
   commit WIP, stop. Stop timeout 2 minutes (configurable) → forced stop, event
   FORCED_STOP. Worktrees and uncommitted changes are preserved. Immediately create
   the stop file with
   `node <skill-dir>/scripts/dev-loop-note.mjs stop-file --repo <repo> --plan <plan-id>
   --op create` (`--exec-dir <execution_dir>` in a subagent context; `state-schema.md`,
   section 4a): the watchdog exits on its first poll and consumes the file; its
   completion is recorded, not waited on.
3. Check: no pending Git operations, worktrees match state.yaml.
4. Do not mutate task statuses. `paused_from` = current status.
5. Status PAUSED, event PAUSED, notification: stopped tasks, preserved worktrees.

With an active batch: pause the active item cycle first (steps 1–5 above), then
`node <skill-dir>/scripts/dev-loop-batch.mjs batch-apply --batch <batch-id> --op pause`
(status PAUSED, `BATCH_PAUSED` via the WAL). Create the batch stall marker with
`node <skill-dir>/scripts/dev-loop-note.mjs stop-file --exec-dir <execution_dir> --op create
--file stall.stop`; notification with the queue position. No active item cycle
(between items) — the batch pauses directly.
