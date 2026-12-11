# Dev Loop Command: /dev-loop plan

## Metadata

- id: `dev-loop-command-plan`
- version: 8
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
result is a cycle in status `PLANNED` with a ready `plan.md`; the cycle is parked —
it occupies no lane and blocks no further planning
(`../references/state-machine.md`, section 1a); continuation is
`/dev-loop exec <plan-id>` (continuation branch, `exec.md`).

The notification formats and the general command rules are owned by
`index.md`; this file does not restate them.

## Argument

A file path or inline text, same as `/dev-loop exec`. For a path — verify the file
exists and is accessible before the Readiness Check. Missing/inaccessible → reject with
a reason; step 2 is not performed.

## Steps

| # | Step | Actor | Outcome |
|---|---|---|---|
| 1 | Registry, per the lanes (`../references/state-machine.md`, section 1a): a cycle in PLANNING holds the planning lane → reject: the interactive planning session is single. Dev-lane cycles (RUNNING/GATE/PAUSED/dev-origin BLOCKED) and parked PLANNED cycles do not block planning → step 2 | Orchestrator | — |
| 2 | Organizational Readiness Check, same as `/dev-loop exec` step 2, except the cycle root is not resolved | Orchestrator | Failure → report with the list of unresolved items; cycle is not created |
| 3 | Substantive Readiness Check with clarification rounds, same as `/dev-loop exec` step 3 (`exec.md`): material gaps → clarifying questions in rounds (at most 3), answers recorded into the statement draft; remaining gaps after the cap → explicit "as is" decision of the user | Planner (in-session duty — `../SKILL.md`, section 7) | Gaps closed or accepted "as is" → step 4; refused → cycle is not created |
| 4 | Create `.execution/<plan-id>/` by `cycle-create` (state.yaml status READY, log.md, index.md entry), event READINESS_PASSED; fix `planning_provider` in state.yaml (step 7 resolution) | Orchestrator | — |
| 5 | Approval request: show the final task statement (goal, result, criteria, risks and mitigations), wait for explicit consent | Orchestrator | Refusal → `cycle-remove`, APPROVAL_DENIED notification. Cycle is not created |
| 6 | Approval received → event APPROVAL, status PLANNING | Orchestrator | — |
| 7 | Resolve the planning provider per `../providers/index.md`, rule 3. Unknown provider id → reject with the reason; the structure is removed by `cycle-remove` | Orchestrator | — |
| 8 | Execution Plan into `plan.md` by the contract of the resolved provider (`../providers/index.md`); the provider's planning-artifact id is fixed in `state.yaml` as `planning_ref` (`state-schema.md`, section 3); then the plan quality checklist (`../references/agent-contracts.md`, section 13) — blocking. The provider's own gate (for example `openspec validate`) and the checklist are both blocking, neither replaces the other: a failed check → Planner rework within PLANNING; after 2 failed attempts (per gate) → BLOCKED with the category per the cause | Planner (in-session duty — `../SKILL.md`, section 7) | Problem requiring the user → step 9; plan ready → step 10 |
| 9 | Status BLOCKED, notification with the reason | Orchestrator | User decision → `/dev-loop resume` |
| 10 | PLAN_READY notification (plan, subtasks, dependencies, parallelization); planning artifacts commit per `git-lifecycle.md` section 7a by `plan-artifacts-commit --plan <plan-id> --artifact <repo-relative-path>...` while HEAD is `base_branch` (a versioned provider artifact is committed onto the base branch before `plan_base` is fixed; `committed:false` with `no_artifact_ref` is legal); fix `plan_base` to the current base-branch HEAD after the artifact commit (the full 40-hex `git rev-parse` hash) through `dev-loop-wal.mjs apply-state`; loop-log `PLAN_READY`; status PLANNED. No working branch is created. Stop — the cycle is parked: planning the next task is not blocked | Orchestrator | Continuation — `/dev-loop exec <plan-id>` (continuation branch, `exec.md`) |

## Out of scope of this command

Working branch, task branches, worktrees, coder sessions, review, integration, Gate —
all of it starts only in `/dev-loop exec`. A cycle in `PLANNED` holds no Git resources
besides the repository itself; the only Git mutation of planning is the planning
artifacts commit onto the base branch (`git-lifecycle.md`, section 7a) — it creates no
branches and no worktrees. `/dev-loop pause` does not apply to it (no active
agents), `/dev-loop cancel` and `/dev-loop status` do.

## Plan revision before execution (status PLANNED)

User remarks to the plan after PLAN_READY and before `/dev-loop exec` are a plan
revision, not a blocker: Planner amends the plan by the versioning protocol
(`../references/state-schema.md`, section 2), the status stays PLANNED, PLAN_UPDATED
event, PLAN_READY notification with the change summary. Material changes to
requirements, goals, scope, or acceptance criteria are not remarks — they route as
PLAN blockers and require a new Approval.

## Blocking rules

A problem found by Planner during planning is routed exactly as in `/dev-loop exec`
step 8: status BLOCKED, notification, user decision via `/dev-loop resume`. Provider
gate and checklist failures do not create task blockers (there are no tasks yet); the
rework counter is 2 per gate (the provider's own gate and the plan quality checklist of
`../references/agent-contracts.md`, section 13), after which the cycle is BLOCKED with
the category per the cause: PLAN — the statement cannot be planned; EXTERNAL — the
provider's tooling (for example, the openspec CLI or the `openspec/` directory is
unavailable).
