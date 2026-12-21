# Dev Loop Command: /dev-loop resume

## Metadata

- id: `dev-loop-command-resume`
- version: 5
- owner: Orchestrator
- scope: behavior of the resuming command `/dev-loop resume`
- required: `../references/state-schema.md`, `../references/state-machine.md`, `../references/agent-contracts.md`
- references: `index.md`, `../roles/orchestrator.md`
- related: none
- status: approved

Preconditions: status PAUSED or BLOCKED, or a batch in status PAUSED or BLOCKED.
Otherwise reject. Shared command rules and notification formats — `index.md`.

1. Consistency check (`../references/state-schema.md`, section 6): discrepancy →
   recovery; not resolvable → stay in the current status, RECOVERY_FAILED notification
   with the list, user decision.
2. For BLOCKED: run
   `node <skill-dir>/scripts/dev-loop-op.mjs resume-target --repo <repo> --plan <plan-id>`.
   The command resolves the target: primary — `blocked_from`; fallback — the last
   `<STATUS>→BLOCKED` transition in `log.md`; a disagreement between the field and the
   log is a recovery route (`blocked_from_mismatch`). No active blockers in state.yaml;
   removal is recorded by UNBLOCK events; if needed the plan is reassembled by Planner
   (vN+1). The command reports `preconditions_ok:false` with the active blockers;
   blockers remain with no executable tasks → reject with the list.
3. Status → the target of the resumed phase (`../references/state-machine.md`,
   section 2): PAUSED — `paused_from` (RUNNING/GATE); BLOCKED — the status of its
   origin: dev-phase BLOCKED → RUNNING, plan-phase BLOCKED → PLANNING or PLANNED
   (PLANNED result = the cycle is parked). The status change is applied by
   `dev-loop-op.mjs transition --level loop --to <target>` (the `target_is_paused_from`
   / `blocked_origin_matches` / `unblock_loop` guards; a BLOCKED exit clears
   `blocked_from` atomically). Remove a stale `watchdog.stop` if present with
   `node <skill-dir>/scripts/dev-loop-note.mjs stop-file --repo <repo> --plan <plan-id>
   --op delete` (resume after a forced stop of the previous process), then build the
   watchdog start line with
   `node <skill-dir>/scripts/dev-loop-note.mjs watchdog-argv --repo <repo> --plan <plan-id>`
   and start it per the Running rules (`state-schema.md`, section 4a;
   `roles/orchestrator.md`, 5a) — only when the target status is RUNNING or GATE; a
   parked (PLANNED) result starts no watchdog and no coder sessions.
4. Dev origin only — incomplete tasks: status RUNNING preserved, iteration preserved.
   New coder sessions, input — the full `coder-rN.md` of the current attempt (resume
   of the same attempt).
5. Event RESUMED, notification: resumed tasks, blockers, gate round.

With a batch in status PAUSED: resume the active item cycle (steps above), then
`node <skill-dir>/scripts/dev-loop-batch.mjs batch-apply --batch <batch-id> --op resume`
(status RUNNING, `BATCH_RESUMED` via the WAL); with no active item cycle, the queue
continues. With a batch in status BLOCKED: resolve the cause per `batch-schema.md`,
section 5 and use `batch-apply --op resume [--requeue <item-id>]...`; `--requeue`
returns a BLOCKED item to PENDING with `result: null`, without it the item stays
BLOCKED by the user's decision. Every BLOCKED item cycle of the batch is released
before the batch resume (`batch-schema.md`, section 5, rule 5): run the cancel
protocol on it — including the cycle of a requeued item, whose re-run starts a fresh
cycle. Without the release the next item dispatch is refused with `dev_lane_busy`.
Batch resume is rejected while active blockers remain
unresolved. Delete the batch stall marker with
`node <skill-dir>/scripts/dev-loop-note.mjs stop-file --exec-dir <execution_dir> --op delete
--file stall.stop` and start `scripts/dev-loop-stall.mjs --dir <execution_dir>` after
`BATCH_RESUMED`.
