# Dev Loop Command: /dev-loop plan

## Metadata

- id: `dev-loop-command-plan`
- version: 1
- owner: Orchestrator
- scope: behavior of the planning-only command `/dev-loop plan`
- required: `../references/state-schema.md`, `../references/state-machine.md`, `../providers/index.md`, and the file of the resolved provider in `../providers/`
- references: `../references/agent-contracts.md`, `../roles/orchestrator.md`, `../roles/planner.md`
- related: `index.md`
- status: approved

## Semantics

`/dev-loop plan <task-statement>` runs the planning stage of a cycle and stops at a
ready plan. It performs the Readiness Checks, Approval, and planning — and does not
start execution: no working branch, no worktrees, no coder sessions, no merges. The
result is a cycle in status `PLANNED` with a ready `plan.md`; continuation is
`/dev-loop exec` (continuation branch, `index.md`).

The notification formats and the general command rules are owned by
`index.md`; this file does not restate them.

## Argument

A file path or inline text, same as `/dev-loop exec`. For a path — verify the file
exists and is accessible before the Readiness Check. Missing/inaccessible → reject with
a reason; step 2 is not performed.

## Steps

| # | Step | Actor | Outcome |
|---|---|---|---|
| 1 | Registry: does an active cycle exist? Yes → reject: plan_id + link to `/dev-loop status`. No → step 2 | Orchestrator | — |
| 2 | Organizational Readiness Check, same as `/dev-loop exec` step 2, except worktree creation is not required | Orchestrator | Failure → report with the list of unresolved items; cycle is not created |
| 3 | Substantive Readiness Check: goal, requirements, result, acceptance criteria, constraints, risks — complete and consistent | Planner | Material gaps → a list of clarifications to the user; cycle is not created |
| 4 | Create `.execution/<plan-id>/` (state.yaml status READY, log.md, index.md entry), event READINESS_PASSED; fix `planning_provider` in state.yaml (step 7 resolution) | Orchestrator | — |
| 5 | Approval request: show the final task statement (goal, result, criteria, risks and mitigations), wait for explicit consent | Orchestrator | Refusal → delete the cycle structure, APPROVAL_DENIED notification. Cycle is not created |
| 6 | Approval received → event APPROVAL, status PLANNING | Orchestrator | — |
| 7 | Resolve the planning provider: `planning.provider` from `dev-loop/config.yaml` (`../references/state-schema.md`, section 3a). File absent or key absent → `builtin`. Unknown provider id → reject with the reason; the structure is deleted | Orchestrator | — |
| 8 | Execution Plan into `plan.md` by the contract of the resolved provider (`../providers/index.md`); the provider gate (for example `openspec validate`) is blocking — a failed gate → Planner rework within PLANNING; after 2 failed attempts → BLOCKED with the category per the cause | Planner | Problem requiring the user → step 9; plan ready → step 10 |
| 9 | Status BLOCKED, notification with the reason | Orchestrator | User decision → `/dev-loop resume` |
| 10 | PLAN_READY notification (plan, subtasks, dependencies, parallelization); status PLANNED. Stop | Orchestrator | Continuation — `/dev-loop exec` |

## Out of scope of this command

Working branch, task branches, worktrees, coder sessions, review, integration, Gate —
all of it starts only in `/dev-loop exec`. A cycle in `PLANNED` holds no Git resources
besides the repository itself; `/dev-loop pause` does not apply to it (no active
agents), `/dev-loop cancel` and `/dev-loop status` do.

## Blocking rules

A problem found by Planner during planning is routed exactly as in `/dev-loop exec`
step 8: status BLOCKED, notification, user decision via `/dev-loop resume`. Provider
gate failures do not create task blockers (there are no tasks yet); the rework counter
for the gate is 2, after which the cycle is BLOCKED with the category per the cause:
PLAN — the statement cannot be planned; EXTERNAL — the provider's tooling (for
example, the openspec CLI or the `openspec/` directory is unavailable).
