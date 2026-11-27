# Dev Loop Command: /dev-loop resume

## Metadata

- id: `dev-loop-command-resume`
- version: 4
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
2. For BLOCKED: no active blockers in state.yaml; removal is recorded by UNBLOCK
   events; if needed the plan is reassembled by Planner (vN+1). Blockers remain with no
   executable tasks → reject with the list.
3. Status → the target of the resumed phase (`../references/state-machine.md`,
   section 2): PAUSED — `paused_from` (RUNNING/GATE); BLOCKED — the status of its
   origin: dev-phase BLOCKED → RUNNING, plan-phase BLOCKED → PLANNING or PLANNED
   (PLANNED result = the cycle is parked). Remove a stale `watchdog.stop` if present
   (resume after a forced stop of the previous process), then start the watchdog per
   the Running rules (`state-schema.md`, section 4a; `roles/orchestrator.md`, 5a) —
   only when the target status is RUNNING or GATE; a parked (PLANNED) result starts
   no watchdog and no coder sessions.
4. Dev origin only — incomplete tasks: status RUNNING preserved, iteration preserved.
   New coder sessions, input — the full `coder-rN.md` of the current attempt (resume
   of the same attempt).
5. Event RESUMED, notification: resumed tasks, blockers, gate round.

With a batch in status PAUSED: resume the active item cycle (steps above), then the
batch — status RUNNING, `loop-log.md` `BATCH_RESUMED`; with no active item cycle, the
queue continues. With a batch in status BLOCKED: the cause resolved per
`batch-schema.md`, section 5 — the failed item re-runs (status PENDING again) or is
marked BLOCKED by the user's decision; batch status RUNNING, `BATCH_RESUMED`. Batch
resume is rejected while active blockers remain unresolved.
