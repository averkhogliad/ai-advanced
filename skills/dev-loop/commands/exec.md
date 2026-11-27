# Dev Loop Command: /dev-loop exec

## Metadata

- id: `dev-loop-command-exec`
- version: 2
- owner: Orchestrator
- scope: behavior of the cycle-start command `/dev-loop exec` and of the continuation branch from `PLANNED`
- required: `../references/state-schema.md`, `../references/state-machine.md`, `../references/git-lifecycle.md`
- references: `../roles/orchestrator.md`, `../workflows/dev-loop.md`, `../providers/index.md`, `index.md`
- related: none
- status: approved

## Alias and argument

Alias: the bare `/dev-loop <task-statement>` — the `exec` subcommand is implied
(`../SKILL.md`, section 2.1).

Argument: a file path or inline text. For a path — verify the file exists and is
accessible before the Readiness Check. Missing/inaccessible → reject with a reason;
step 2 is not performed.

## Steps

| # | Step | Actor | Outcome |
|---|---|---|---|
| 1 | Registry: does an active cycle exist? No → step 2. A cycle in status PLANNED → continuation branch (below). Any other status → reject: plan_id + link to `/dev-loop status` | Orchestrator | — |
| 2 | Organizational Readiness Check: repository accessible; git correct; working dir and branch determined; no uncommitted changes; `worktrees_root` available for worktree creation; `.execution/` writable | Orchestrator | Failure → report with the list of unresolved items; cycle is not created |
| 3 | Substantive Readiness Check with clarification rounds: goal, requirements, result, acceptance criteria, constraints, risks, non-goals — complete and consistent. Material gaps → clarifying questions to the user in rounds (at most 3), answers recorded into the statement draft; gaps remaining after the cap → explicit "as is" decision: the user accepts the statement with the open questions recorded in it, or the cycle is not created (`../roles/planner.md`, Readiness stage) | Planner | Gap closed → step 4; refused or "as is" declined → cycle is not created |
| 4 | Create `.execution/<plan-id>/` (state.yaml status READY, log.md, index.md entry), event READINESS_PASSED | Orchestrator | — |
| 5 | Approval request: show the final task statement (goal, result, criteria, risks and mitigations), wait for explicit consent | Orchestrator | Refusal → delete the cycle structure, APPROVAL_DENIED notification. Cycle is not created |
| 6 | Approval received → event APPROVAL, status PLANNING | Orchestrator | — |
| 7 | Execution Plan into `plan.md` by the planning provider resolved from `dev-loop/config.yaml` (registry and contracts: `../providers/index.md`; the resolved provider is fixed in `state.yaml` as `planning_provider`); then the plan quality checklist (`../references/agent-contracts.md`, section 13) — blocking together with the provider's own gate | Planner | Problem requiring the user → step 8; plan ready → step 9 |
| 8 | Status BLOCKED, notification with the reason | Orchestrator | User decision → `/dev-loop resume` |
| 9 | Create the working branch `exec/<plan-id>`; status RUNNING; PLAN_READY notification (plan, subtasks, dependencies, parallelization, number of coders) | Orchestrator | Then — Workflow `../workflows/dev-loop.md` |

## Continuation branch (step 1: a cycle in status PLANNED, created by `/dev-loop plan`)

1. The plan is already approved and present (`plan.md`, PLAN_READY sent); Approval is
   not requested again.
2. Create the working branch `exec/<plan-id>`; status PLANNED → RUNNING; PLAN_READY
   is not repeated (informational event only).
3. Then — Workflow `../workflows/dev-loop.md`.
