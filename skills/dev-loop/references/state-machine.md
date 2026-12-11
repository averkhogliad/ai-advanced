# Dev Loop State Machine

## Metadata

- id: `dev-loop-state-machine`
- version: 8
- owner: Orchestrator
- scope: states and transitions of the Dev Loop cycle and tasks; rules for counters and blockers
- required: none
- references: `state-schema.md`, `git-lifecycle.md`, `agent-contracts.md`
- related: none
- status: approved

Loading: this document is a canonical source. Cross-references are informational;
mandatory loading follows `../SKILL.md`, section 4.

## 1. Cycle states

| Status | Semantics |
|---|---|
| `INIT` | Working status inside the start command: Readiness Checks are running. The instance is not persisted |
| `READY` | Checks passed, cycle structure created, awaiting Approval |
| `PLANNING` | Approval received, Planner is preparing the Execution Plan |
| `PLANNED` | `plan.md` ready, PLAN_READY sent; parked — no Git resources besides the repository, no agent sessions, occupies no lane |
| `RUNNING` | Task execution |
| `GATE` | Final Integration Quality Gate |
| `PAUSED` | Stopped by a user command |
| `BLOCKED` | Continuation is impossible without an external decision; includes the absence of executable tasks |
| `COMPLETED` | Gate passed, cycle finished successfully; post-cycle finalization to `base_branch` is tracked separately (`git-lifecycle.md`, section 8) and does not change task statuses |
| `CANCELLED` | Cancelled by a user command |

A failed `INIT` does not create a cycle: the instance is not saved, a report on the
cause is given to the user.
A separate WAITING state is not introduced: the absence of executable tasks is `BLOCKED`.
`PAUSED` is not reachable from `PLANNED`: there are no active agent sessions to stop;
from `PLANNED` the user commands are `/dev-loop exec` (continuation), `/dev-loop
status`, `/dev-loop cancel`.

## 1a. Lanes

Capacity rules of the loop. A lane is occupied by a cycle status; the invariant is
enforced by the registry step of the mutation commands (`../commands/plan.md`,
`../commands/exec.md`).

| Lane | Statuses | Capacity |
|---|---|---|
| Planning | `PLANNING` | at most one — the interactive phase (clarifications, Approval, planning session) is single |
| Dev | `RUNNING`, `GATE`, `PAUSED` | at most one |
| Parked | `PLANNED` | no cap — several parked cycles may coexist; they block no other cycle |

`BLOCKED` keeps the lane of its origin: dev-phase BLOCKED holds the dev lane until
resolved; PLAN-phase BLOCKED (from `PLANNING` or `PLANNED`) holds the planning lane
only if its origin is `PLANNING`.

## 2. Cycle transitions

| Transition | Guard |
|---|---|
| `INIT → READY` | both Readiness Checks passed; the fact is fixed by the READINESS_PASSED event when the cycle structure is created |
| `READY → PLANNING` | Approval received, the fact recorded in log |
| `PLANNING → RUNNING` | Execution Plan created, user informed (PLAN_READY notification); planning artifacts commit (`git-lifecycle.md`, section 7a); `planning_ref` and `plan_base` fixed in state.yaml (`state-schema.md`, section 3) |
| `PLANNING → PLANNED` | `/dev-loop plan` only: plan created, PLAN_READY sent (`../commands/plan.md`) |
| `PLANNED → RUNNING` | `/dev-loop exec <plan-id>` continuation branch; no repeated Approval (`commands/index.md`); guards before it: `precondition_cycles` all COMPLETED, `plan_base` verified against the current base (drift → classification per `../commands/exec.md`, continuation branch: meta shift → `PLAN_BASE_SHIFT` re-fix without verification; otherwise → blocking plan verification, `PLAN_BASE_SHIFT` on pass) |
| `PLANNED → BLOCKED` | provider gate exhausted (2 attempts) or a planning problem requiring a user decision |
| `PLANNED → CANCELLED` | allowed: `/dev-loop cancel`; no agent sessions, only the cycle structure is removed |
| `PLANNING → BLOCKED` | Planner found a problem requiring a user decision |
| `RUNNING → GATE` | all tasks have status DONE |
| `RUNNING → BLOCKED` | no executable tasks: all incomplete tasks are BLOCKED |
| `GATE → COMPLETED` | Gate QA and Gate Reviewer: no BLOCKING remarks |
| `GATE → RUNNING` | follow-up tasks created, `gate_rounds_used < max_gate_rounds` |
| `GATE → BLOCKED` | rounds exhausted, escalation to the user |
| `RUNNING/GATE → PAUSED` | `/dev-loop pause` command; pause protocol performed |
| `PAUSED → RUNNING/GATE` | `/dev-loop resume`, state/log/Git check passed; target status is `paused_from` |
| `BLOCKED → RUNNING` | `/dev-loop resume` after dev-blockers are cleared; dev-lane BLOCKED returns to RUNNING |
| `BLOCKED → PLANNING` | `/dev-loop resume`: BLOCKED reached from PLANNING returns to PLANNING (`../commands/plan.md`, step 9) |
| `BLOCKED → PLANNED` | `/dev-loop resume`: BLOCKED reached from PLANNED returns to PLANNED |
| any → `CANCELLED` | `/dev-loop cancel` command, cancel protocol performed |
| `PAUSED → CANCELLED` | allowed: cancel from pause |

## 3. Task states

| Status | Semantics |
|---|---|
| `PENDING` | In the plan, dependencies not satisfied |
| `READY` | Dependencies satisfied, awaiting a slot |
| `RUNNING` | Active coder attempt |
| `REVIEW` | Coder submitted (`status: done`), review is running |
| `REWORK` | Attempt failed, the next one is being prepared |
| `INTEGRATION` | Review passed, staged squash-merge and tests are running |
| `INTEGRATED` | Changes staged in the working branch, awaiting integration review |
| `DONE` | A commit that passed review in the working branch |
| `BLOCKED` | Further execution of the task is impossible without an external decision |

`INTEGRATED` semantics: changes are staged (merge --squash), no commit in the working
branch yet.
`DONE`: a commit that passed integration review in the working branch.

## 4. Task transitions

| Transition | Guard |
|---|---|
| `PENDING → READY` | all `depends_on` are DONE |
| `READY → RUNNING` | a free slot; re-check of conflicts by `areas` passed; `iteration` = 1, `infra_retries` = 0 |
| `RUNNING → REVIEW` | Coder Report: `status: done` |
| `RUNNING → REWORK` | Coder Report: `status: failed`; guard `iteration < max`, otherwise BLOCKED |
| `RUNNING → BLOCKED` | Coder Report: `status: blocked` (category PLAN or EXTERNAL) |
| `RUNNING → RUNNING` | infra-retry: same `iteration`, `infra_retries` +1; cap 2, then BLOCKED with category EXTERNAL |
| `REVIEW → REWORK` | there are BLOCKING remarks; at `iteration` = 5 or 10 — Strategy Reset first; guard `iteration < max` |
| `REVIEW → INTEGRATION` | review verdict pass |
| `REVIEW → BLOCKED` | Reviewer Report: `verdict: blocked`, category PLAN or EXTERNAL |
| `REWORK → RUNNING` | a new attempt; `iteration` +1, `infra_retries` = 0 |
| `INTEGRATION → INTEGRATED` | staged squash-merge passed, tests of the affected scope are green |
| `INTEGRATION → REWORK` | merge passed, tests of the staged state are red; Planner triage determined the scope; `iteration < max` |
| `INTEGRATION → BLOCKED` | Integration Agent: `unresolved`, category PLAN |
| `INTEGRATED → DONE` | integration review pass; commit created |
| `INTEGRATED → REWORK` | integration review fail; Planner triage: the problem is in the task's scope; a new branch from the HEAD of the working branch; `iteration` +1 |
| `INTEGRATED → BLOCKED` | Planner triage: PLAN outside authority, or `iteration` = max |
| `BLOCKED → READY` | only a blocker of category EXTERNAL is cleared and `iteration < max`; clearing is recorded in log (event UNBLOCK) |

Forbidden transitions: `DONE → BLOCKED`, `DONE →` any working status. DONE is terminal.

Plan vN+1 with a changed task statement (TASK_UPDATED): affected tasks in statuses
RUNNING/REVIEW/INTEGRATION/INTEGRATED move to REWORK — the agent session is stopped by
the stop protocol, WIP committed, staged changes reset. DONE is terminal; the rollback of
completed work goes through a follow-up task (Planner).

## 5. Counters

### 5.1 `iteration`

- An iteration = each entry of a task into `RUNNING`.
- First entry (`READY → RUNNING`) — `iteration` = 1.
- Each `REWORK → RUNNING` increments.
- infra-retry and resume after pause do not change `iteration`.

### 5.2 `infra_retries`

- Infra-retry: an agent session died without a Report, a tool is unavailable, a stop
  timeout.
- Classification: a Report with status `done/failed/blocked` — the attempt's result; no
  Report on a failure — infra-retry.
- Interrupted session (Aborted, external cancel, harness failure without a Report and
  without the stop protocol): also infra-retry, but with a mandatory incident record
  first — `SESSION_INTERRUPTED` (`state-schema.md`, section 4), built from facts only.
  A user cancel of a hung session is an interruption, not an agent failure — never
  recorded as the agent's error.
- Facts on files decide, not harness notifications: an empty, late, or absent
  completion notification is not proof of death or life — the attempt's report file
  `<role>-rN.md` and the session's file activity (mtime; the `last_heartbeat` stamp
  is report evidence, not a liveness signal — `agent-contracts.md`, section 11,
  rule 3) are. Report file present → no
  interruption: at most an observability defect, no retry. No report and mtime-based
  staleness beyond the budget → `SESSION_INTERRUPTED` + retry. Conversely, a stop protocol
  or a timeout does not prove death either: a session may return a valid report after
  the stop window; the report file still decides.
- The retry after an interruption is a fresh session (seq + 1) of the same attempt;
  resuming a dead session is prohibited.
- Cap: 2 per attempt. Exhaustion → task BLOCKED, category EXTERNAL. No iteration is
  spent.
- Resume after the infrastructure cause is removed does not create a new iteration.
- Reset to 0 on each entry into RUNNING.

### 5.3 `gate_rounds_used`

- Increment on each Gate launch.
- Cap `max_gate_rounds` = 3 (configurable in budget).
- Each Gate round checks the full integrated result, not only follow-up tasks.

### 5.4 `max_iterations_per_task` = 15

Configurable in budget. After 15 iterations the task is BLOCKED.
Early stop: evident looping is a ground to stop earlier; the decision is recorded by
Planner via a Strategy Reset report with a verdict of futility.

## 6. Strategy Reset

- Launch: transition into REWORK at `iteration` = 5 or 10.
- Performer: Planner. Report: `tasks/<ID>/reset-rN.md` (contract in `agent-contracts.md`).
- Input: compressed summaries of attempts, Reviewer remarks, test results, history of
  previous Resets.
- A Reset without a verifiable difference from previous attempts is prohibited.
- Reset does not change acceptance criteria. Requires a task-statement change → PLAN
  blocker, escalation.
- The result is included in the next attempt's context.

## 7. BLOCKED

### 7.1 Task-level

- Sources: PENDING / READY / RUNNING / REVIEW / INTEGRATION / INTEGRATED. DONE is
  excluded.
- Causes (closed list): iteration limit; PLAN outside Planner authority; EXTERNAL;
  unresolvable technical blocker.
- Task-level BLOCKED does not move the cycle to BLOCKED while executable independent
  tasks remain.
- Dependent tasks stay PENDING.
- Clearing: EXTERNAL → the task returns (BLOCKED → READY); PLAN or iteration limit →
  the task is terminal, continuation via a follow-up task (Planner).

### 7.2 Loop-level

- Conditions: all incomplete tasks are BLOCKED, or a cycle-level blocker (repository
  unavailable, environment broken; from `PLANNED` — the planning provider gate
  exhausted, categories per `commands/plan.md`).
- Semantics: halted, requires an external decision. It is not PAUSED.
- Not set artificially when executable work is available.
- Clearing: `/dev-loop resume` after blockers are cleared; all active blockers in
  state.yaml must be closed by UNBLOCK events.

### 7.3 Routing

| Category | Route |
|---|---|
| `IMPLEMENTATION` | Return to Coder |
| `REVIEW` | Return to Coder |
| `PLAN` | Planner; within authority — plan vN+1 without BLOCKED |
| `EXTERNAL` | User; task-level does not halt the cycle |

When plan and implementation problems are found simultaneously, the plan problem is
resolved first.
The blocker category is set by the reporter (Coder/Reviewer/Gate QA/Integration Agent);
Orchestrator executes the routing table and makes no technical decisions.

## 8. Invariants

1. Every transition is accompanied by an event in log.md written through
   `scripts/dev-loop-wal.mjs` (WAL, see `state-schema.md`, sections 4 and 5).
2. `state.yaml` is mutated only by Orchestrator. Subagents write only their own files in
   `tasks/` and `gate/`.
3. Orchestrator does not treat `status: failed` as readiness for review.
4. No task is in two active statuses at once.
5. Active worktrees and branches correspond to tasks in statuses
   RUNNING/REVIEW/REWORK/INTEGRATION/INTEGRATED. A missing worktree directory is not
   a defect of this invariant when it is recovered per `git-lifecycle.md`,
   section 2, rule 7 (`WORKTREE_RECREATED`).
6. A commit in the working branch is created only after tests and integration review
   have passed.
7. Lanes (section 1a) hold: at most one cycle in `PLANNING`, at most one in
   `RUNNING`/`GATE`/`PAUSED`; `BLOCKED` keeps the lane of its origin; `PLANNED`
   occupies no lane.
8. A cycle whose provider created a planning artifact binds it in `state.yaml`
   (`planning_ref`, `state-schema.md` section 3); missing binding for such a provider
   is an integrity defect caught by the command step 0 checks.