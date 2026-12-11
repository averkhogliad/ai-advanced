# Dev Loop State Machine

## Metadata

- id: `dev-loop-state-machine`
- version: 9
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

Every transition is executed by `dev-loop-op.mjs transition --level loop`; the command
evaluates the guard and a refusal (exit 2 with a machine reason) is a blocker, never a
manual state edit. Kind: `computed` — state/log/index facts; `evidence` — an external
file or `event:<id>` passed with `--evidence`; `protocol` — a process step fixed by the
command. A transition into `BLOCKED` writes `blocked_from` = the from-status atomically;
a transition out of `BLOCKED` clears it.

| Transition | Kind | Guard |
|---|---|---|
| `INIT → READY` | protocol (start command, pre-persist) | both Readiness Checks passed; the fact is fixed by the READINESS_PASSED event when the cycle structure is created. INIT is not persisted and this row is executed by the start command, not by `dev-loop-op.mjs transition` |
| `READY → PLANNING` | computed | Approval received, the fact recorded in log (`approval_recorded`); the planning lane is free (`planning_lane_free`) |
| `PLANNING → RUNNING` | computed + evidence | Execution Plan created, user informed (PLAN_READY notification); planning artifacts commit (`git-lifecycle.md`, section 7a); `planning_ref` and `plan_base` fixed in state.yaml (`state-schema.md`, section 3: `planning_ref` is null for builtin, non-null for artifact providers) (`plan_fixed`, `dev_lane_free`) |
| `PLANNING → PLANNED` | evidence | `/dev-loop plan` only: plan created, PLAN_READY sent (`../commands/plan.md`) |
| `PLANNED → RUNNING` | computed | `/dev-loop exec <plan-id>` continuation branch; no repeated Approval (`commands/index.md`); guards before it: `precondition_cycles` all COMPLETED (`preconditions_completed`), `plan_base` verified against the current base (`plan_base_intact`; drift → classification per `../commands/exec.md`), dev lane free (`dev_lane_free`) |
| `PLANNED → BLOCKED` | evidence | provider gate exhausted (2 attempts) or a planning problem requiring a user decision |
| `PLANNED → CANCELLED` | protocol | allowed: `/dev-loop cancel`; no agent sessions, only the cycle structure is removed |
| `PLANNING → BLOCKED` | evidence | Planner found a problem requiring a user decision |
| `RUNNING → GATE` | computed | all tasks have status DONE (`tasks_all_done`); GATE_ROUND bumps `gate_rounds_used` |
| `RUNNING → BLOCKED` | computed | no executable tasks: all incomplete tasks are BLOCKED (`no_executable`) and a loop blocker is recorded (`blocker_recorded`) |
| `GATE → COMPLETED` | evidence | Gate QA and Gate Reviewer: no BLOCKING remarks |
| `GATE → RUNNING` | computed + evidence | follow-up tasks created, `gate_rounds_used < max_gate_rounds` (`gate_rounds_lt_max`) |
| `GATE → BLOCKED` | computed + evidence | rounds exhausted (`gate_rounds_ge_max`), escalation to the user, `blocker_recorded` |
| `RUNNING/GATE → PAUSED` | protocol | `/dev-loop pause` command; pause protocol performed |
| `PAUSED → RUNNING/GATE` | computed + evidence | `/dev-loop resume`, state/log/Git check passed; target status is `paused_from` (`target_is_paused_from`) |
| `BLOCKED → RUNNING` | computed + evidence | `/dev-loop resume` after dev-blockers are cleared (`unblock_loop`, `dev_lane_free`); the dev-lane BLOCKED returns to RUNNING |
| `BLOCKED → PLANNING` | computed + evidence | `/dev-loop resume`: BLOCKED reached from PLANNING returns to PLANNING (`blocked_origin_matches`, `unblock_loop`; `../commands/plan.md`, step 9) |
| `BLOCKED → PLANNED` | computed + evidence | `/dev-loop resume`: BLOCKED reached from PLANNED returns to PLANNED (`blocked_origin_matches`, `unblock_loop`) |
| any → `CANCELLED` | protocol | `/dev-loop cancel` command, cancel protocol performed; terminal statuses are excluded; `paused_from` and `blocked_from` are cleared atomically |
| `PAUSED → CANCELLED` | protocol | allowed: cancel from pause |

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

`INTEGRATED` semantics: changes are staged by `integration-merge` (`merge --squash`),
no commit in the working branch yet.
`DONE`: a commit created by `integration-commit` that passed integration review in the
working branch.

## 4. Task transitions

Every task transition is executed by `dev-loop-op.mjs transition`; the command
evaluates the guards and checks the evidence reference. Kind is defined as in
section 2. A BLOCKED row requires the blocker to be recorded in `state.yaml` before
the transition (`blocker_recorded`); the blocker event and the transition are two
WAL calls, not one.

| Transition | Kind | Guard |
|---|---|
| `PENDING → READY` | computed | all `depends_on` are DONE (`deps_done`) |
| `PENDING → BLOCKED` | evidence | a recorded blocker (PENDING is a BLOCKED source, section 7.1) |
| `READY → RUNNING` | computed | a free slot (`slot_free`); re-check of conflicts by `areas` passed (`areas_clear`); `branch` matches the task template (`branch_template`); `iteration` = 1 on first entry, preserved on re-entry (§5.1); `session` = 1 on first entry, +1 on re-entry; `infra_retries` = 0 |
| `READY → BLOCKED` | evidence | pre-launch blocker: worktree-add refusal or another task-level fact; `blocker_recorded` |
| `RUNNING → REVIEW` | evidence | Coder Report: `status: done` |
| `RUNNING → REWORK` | computed + evidence | Coder Report: `status: failed`; guard `iteration < max` (`iteration_lt_max`), otherwise BLOCKED; `plan_update` clause for a changed statement (TASK_UPDATED) |
| `RUNNING → BLOCKED` | evidence | Coder Report: `status: blocked` (category PLAN or EXTERNAL); `blocker_recorded` |
| `RUNNING → BLOCKED` | computed + evidence | iteration limit (`iteration_ge_max`) or infra-retry exhaustion (`infra_ge_cap`); `blocker_recorded` for the infra-exhaustion clause |
| `RUNNING → RUNNING` | computed + evidence | infra-retry: same `iteration`, `infra_retries` +1, `session` +1; cap `budget.max_infra_retries` (`infra_lt_cap`), then BLOCKED with category EXTERNAL; event INFRA_RETRY |
| `REVIEW → REWORK` | computed + evidence | there are BLOCKING remarks; at `iteration` = 5 or 10 — Strategy Reset first (`reset_performed`); guard `iteration < max`; `plan_update` clause for TASK_UPDATED |
| `REVIEW → INTEGRATION` | evidence | review verdict pass |
| `REVIEW → BLOCKED` | evidence | Reviewer Report: `verdict: blocked`, category PLAN or EXTERNAL; `blocker_recorded` |
| `REVIEW → BLOCKED` | computed + evidence | iteration limit (`iteration_ge_max`), the STEP_03 route |
| `REWORK → RUNNING` | computed | a new attempt; `iteration` +1, `session` = 1, `infra_retries` = 0; `branch_template` |
| `INTEGRATION → INTEGRATED` | evidence | staged squash-merge passed, tests of the affected scope are green |
| `INTEGRATION → REWORK` | computed + evidence | merge passed, tests of the staged state are red; Planner triage determined the scope; `iteration < max`; `plan_update` clause for TASK_UPDATED |
| `INTEGRATION → BLOCKED` | evidence | Integration Agent: `unresolved`, category PLAN; `blocker_recorded` |
| `INTEGRATED → DONE` | evidence | integration review pass; commit created by `integration-commit` (`GIT_OP` event id — the canonical evidence of the transition) |
| `INTEGRATED → REWORK` | evidence | integration review fail; Planner triage: the problem is in the task's scope; a new branch from the HEAD of the working branch; `iteration` +1; `plan_update` clause for TASK_UPDATED |
| `INTEGRATED → BLOCKED` | evidence | Planner triage: PLAN outside authority (`plan_outside`, `blocker_recorded`), or `iteration` = max (`iteration_limit`) |
| `BLOCKED → READY` | computed + evidence | only a blocker of category EXTERNAL is cleared and `iteration < max` (`last_blocker_external`, `unblock_recorded`, `iteration_lt_max`); clearing is recorded in log (event UNBLOCK) |

Forbidden transitions: `DONE → BLOCKED`, `DONE →` any working status. DONE is terminal.

Plan vN+1 with a changed task statement (TASK_UPDATED): affected tasks in statuses
RUNNING/REVIEW/INTEGRATION/INTEGRATED move to REWORK — the agent session is stopped by
the stop protocol, WIP committed, staged changes reset. These moves are codified as the
`plan_update` clauses of the transition table (RUNNING/REVIEW/INTEGRATION/INTEGRATED →
REWORK). DONE is terminal; the rollback of completed work goes through a follow-up task
(Planner). The explicit forbidden pairs are `DONE → *` (task), `BLOCKED → RUNNING`
(task; the return is only through READY), and the terminal cycle statuses; every pair
outside the table is `unknown_transition`, every explicit forbidden pair is
`forbidden_transition` — both are command refusals (exit 2), not manual edits.

## 5. Counters

### 5.1 `iteration`

- An iteration = each entry of a task into `RUNNING`.
- First entry (`READY → RUNNING`) — `iteration` = 1.
- Re-entry of a `READY` task (for example after `BLOCKED → READY`) preserves the
  current `iteration`; only `REWORK → RUNNING` increments.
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
- Cap: `budget.max_infra_retries` (default 2; an older file without the key reads as 2).
  The cap is enforced by the transition guard `infra_lt_cap`; exhaustion → task
  BLOCKED, category EXTERNAL, through the `infra_exhausted` clause. No iteration is
  spent.
- Resume after the infrastructure cause is removed does not create a new iteration.
- Reset to 0 on each entry into RUNNING.

### 5.3 `gate_rounds_used`

- Increment on each Gate launch.
- Cap `max_gate_rounds` = 3 (configurable in budget).
- Each Gate round checks the full integrated result, not only follow-up tasks.

### 5.4 `max_iterations_per_task` = 15

Configurable in budget. After 15 iterations the task is BLOCKED through the
`iteration_limit` clause (guard `iteration_ge_max`). Early stop: evident looping is a
ground to stop earlier; the decision is recorded by Planner via a Strategy Reset report
with a verdict of futility.

## 6. Strategy Reset

- Launch: transition into REWORK at `iteration` = 5 or 10.
- Performer: Planner. Report: `tasks/<ID>/reset-rN.md` (contract in `agent-contracts.md`).
- The fact of the Reset is fixed by Orchestrator through
  `dev-loop-wal.mjs apply-state` (append to `tasks[id=<ID>].resets`); the transition
  guard `reset_performed` requires that record at iteration 5 or 10 and refuses
  `REVIEW → REWORK` without it.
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
- Transitions into task BLOCKED caused by a report require `blocker_recorded`: the
  blocker record is written first with `apply-state --append blockers --event
  BLOCKER_REPORTED`, then the transition runs; the guard refuses without it. The
  iteration-limit clauses are computed and carry no blocker requirement (the limit
  itself is the reason; the task is terminal on PLAN/limit, section 7.3).
- Causes (closed list): iteration limit; PLAN outside Planner authority; EXTERNAL;
  unresolvable technical blocker.
- Task-level BLOCKED does not move the cycle to BLOCKED while executable independent
  tasks remain.
- Dependent tasks stay PENDING.
- Clearing: EXTERNAL → the task returns (BLOCKED → READY); the guards
  `last_blocker_external` and `unblock_recorded` require that the last blocker is
  EXTERNAL and that an `UNBLOCK` event follows it. PLAN or iteration limit → the task
  is terminal, continuation via a follow-up task (Planner).

### 7.2 Loop-level

- Conditions: all incomplete tasks are BLOCKED, or a cycle-level blocker (repository
  unavailable, environment broken; from `PLANNED` — the planning provider gate
  exhausted, categories per `commands/plan.md`).
- Semantics: halted, requires an external decision. It is not PAUSED.
- Not set artificially when executable work is available.
- Clearing: `/dev-loop resume` after blockers are cleared; all active blockers in
  state.yaml must be closed by UNBLOCK events. The guard `unblock_loop` enforces the
  empty loop blocker list plus an `UNBLOCK` event; the origin target comes from
  `blocked_from` (log fallback) and is compared by `blocked_origin_matches`. A legacy
  BLOCKED state without the `blocked_from` field is read through the last
  `<STATUS>→BLOCKED` log event (`blocked_from_missing_legacy` is an INFO warning); an
  explicit field that disagrees with the log is a recovery defect.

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
Orchestrator executes the routing table and makes no technical decisions. The guard
`blocker_recorded` accepts the whole closed union `IMPLEMENTATION|REVIEW|PLAN|EXTERNAL`;
role-specific subsets do not narrow it.

## 8. Invariants

1. Every transition is accompanied by an event in log.md written through
   `scripts/dev-loop-op.mjs transition`, which spawns the WAL command
   (`scripts/dev-loop-wal.mjs`; `state-schema.md`, sections 4 and 5). A transition
   outside the table or with an unsatisfied guard is refused with exit 2 and a machine
   reason.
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