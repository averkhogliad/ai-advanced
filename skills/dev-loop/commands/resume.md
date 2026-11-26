# Dev Loop Command: /dev-loop resume

## Metadata

- id: `dev-loop-command-resume`
- version: 1
- owner: Orchestrator
- scope: behavior of the resuming command `/dev-loop resume`
- required: `../references/state-schema.md`, `../references/state-machine.md`, `../references/agent-contracts.md`
- references: `index.md`, `../roles/orchestrator.md`
- related: none
- status: approved

Preconditions: status PAUSED or BLOCKED. Otherwise reject. Shared command rules and
notification formats — `index.md`.

1. Consistency check (`../references/state-schema.md`, section 6): discrepancy →
   recovery; not resolvable → stay in the current status, RECOVERY_FAILED notification
   with the list, user decision.
2. For BLOCKED: no active blockers in state.yaml; removal is recorded by UNBLOCK
   events; if needed the plan is reassembled by Planner (vN+1). Blockers remain with no
   executable tasks → reject with the list.
3. Status → RUNNING (for PAUSED — `paused_from` RUNNING/GATE; from BLOCKED always
   RUNNING).
4. Incomplete tasks: status RUNNING preserved, iteration preserved. New coder sessions,
   input — the full `coder-rN.md` of the current attempt (resume of the same attempt).
5. Event RESUMED, notification: resumed tasks, blockers, gate round.
