# Dev Loop Command: /dev-loop cancel

## Metadata

- id: `dev-loop-command-cancel`
- version: 8
- owner: Orchestrator
- scope: behavior of the terminating command `/dev-loop cancel`
- required: `../references/state-schema.md`, `../references/git-lifecycle.md`
- references: `index.md`, `../roles/orchestrator.md`
- related: none
- status: approved

Preconditions: a cycle exists, status is not CANCELLED and not COMPLETED, or an
active batch exists. Step 0 of `index.md` applies with one exception:
`verdict: inconsistent` does not stop the cancel (the cycle is being terminated; new
event ids are still allocated above the highest id visible in the journal), while
`verdict: unreadable` (state or journal unreadable) does stop it, because the cycle
status and its task list cannot be verified. Shared command rules and notification
formats — `index.md`.

1. Event CANCEL_REQUEST. Immediately create `watchdog.stop` in `execution_dir`
   (`state-schema.md`, section 4a) — the watchdog exits on its first poll; or self-stops
   on the CANCELLED status.
2. Stop agents: as in `/dev-loop pause`, the same timeout (pause.md step 2). From
   PLANNED there are no agent sessions; only the cycle structure is removed.
3. Do not start new Git operations; complete started ones.
4. Preserve uncommitted changes: WIP commit into the task branch — by the coder on
   stop, otherwise by Orchestrator on cleanup. Do not lose uncommitted changes.
5. Remove the cycle's worktrees with `worktree-remove` (`git-lifecycle.md`, section
   2a), one per task named in `state.yaml`. The cycle root (`worktrees_root`) is
   never deleted, nor is any directory under the temp base. A refusal of the script
   (uncommitted changes, an unregistered path) keeps the worktree and is reported in
   the final notification. Task branches with commits are preserved (attempt results
   are in them). The working branch is preserved.
6. Do not touch user resources: own ones — only per the state.yaml list.
7. Status CANCELLED, event CANCELLED, final notification: preserved branches, deleted
   worktrees, working branch state; for a provider with planning artifacts — the
   terminal disposition question (`providers/index.md`, the provider's boundaries,
   e.g. `../providers/openspec.md`): keep the change or remove it, the decision is
   recorded in the notification and in `loop-log.md`. Rollback is not performed.

With an active batch: cancel the active item cycle first (steps above), then
`node <skill-dir>/scripts/dev-loop-batch.mjs batch-apply --batch <batch-id> --op cancel`
(status CANCELLED, `BATCH_CANCELLED` via the WAL); then
`node <skill-dir>/scripts/dev-loop-batch.mjs archive --batch <batch-id>` (move +
byte verification to `.execution/batch-history/<batch-id>.yaml`). Create the batch
stall marker with `dev-loop-note.mjs stop-file --exec-dir <execution_dir> --op create
--file stall.stop`. Items not started stay not started; for them the source is left
untouched (backlog entries keep their `queued` status).

The batch failure routing also cancels a single item cycle while the batch stays
RUNNING (`batch-schema.md`, section 5, rule 5, and section 7, rule 6): steps 1-7
above only — the batch command (`batch-apply --op cancel`) is not part of that
routing, and no batch stall marker is created. The item stays BLOCKED (or is
recorded SATISFIED) in `batch.yaml`; the cycle evidence stays in
`.execution/<plan-id>/`.
