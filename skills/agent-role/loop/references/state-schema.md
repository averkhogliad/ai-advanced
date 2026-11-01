# Execution Loop State Schema and Persistence

## Metadata

- id: `execution-loop-state-schema`
- version: 1
- owner: Orchestrator
- scope: storage layout, state.yaml schema, log.md format, write and recovery protocol
- related: `state-machine.md`, `git-lifecycle.md`
- status: approved

## 1. Storage layout

```text
.execution/
  index.md                     # registry of cycles
  <plan-id>/
    plan.md                    # current version of the Execution Plan
    plan-history/
      v1.md                    # previous plan versions
    state.yaml                 # current state, not history
    log.md                     # append-only event journal
    tasks/
      <task-id>/
        task.md                # subtask statement: requirement, dependencies, acceptance criteria. Static
        coder-r1.md            # coder attempt 1; mandatory Report section at the end
        coder-r2.md
        reviewer-r1.md         # review of attempt 1; Report section
        integration.md         # history of integration operations (Integration Agent, staged-merge)
        reset-r5.md            # Strategy Reset report, if any
    gate/
      qa-r1.md                 # final QA, round 1
      reviewer-r1.md           # final Gate Reviewer, round 1
```

Rules:

- `.execution/` — runtime state; not committed into the cycle's working branch.
- `.agents/` and `skills/` — instructions; runtime state is not stored in them.
- Numbering `rN` corresponds to the task iteration; numbering is independent per
  executor type.
- A new attempt — a new file. Other files are not appended to or edited, except
  `integration.md`: re-entries are appended as new sections (`agent-contracts.md`,
  section 8).
- Task recovery: read its directory, the relevant log.md entries for this task, and
  state.yaml. Reconstructing history from scattered directories is not required.

## 2. Plan versioning

Git history is not used for plan versions. The plan-change rule:

1. Orchestrator copies the current `plan.md` to `plan-history/v<plan_version>.md`.
2. Planner writes a new `plan.md`.
3. `state.yaml`: `plan_version` +1.
4. `PLAN_UPDATED` event in log.md: version number, changed tasks, reason.

`task.md` is derived from the plan. When a task changes in the plan, Orchestrator
rewrites its `task.md`, `TASK_UPDATED` event in log.md. Affected tasks in statuses
RUNNING/REVIEW/INTEGRATION/INTEGRATED move to REWORK (`state-machine.md`); the
`PLAN_UPDATED` event detail includes the changed tasks, the disposition of each affected
task, and the list of invalidated work. DONE is not rewritten: the rollback of completed
work goes through a follow-up task.

## 3. state.yaml schema

```yaml
version: 1
plan_id: <plan-id>
status: RUNNING            # READY|PLANNING|RUNNING|GATE|PAUSED|BLOCKED|COMPLETED|CANCELLED
                           # INIT exists only inside the start command and is not persisted
paused_from: null          # RUNNING|GATE|null — status before pause; applies only to PAUSED
plan_version: 1
working_branch: exec/<plan-id>
base_branch: <branch at start>
worktrees_root: <absolute path outside the repository>
last_applied_event_id: 42
updated: <ISO-8601>

budget:
  max_parallel: 3
  max_iterations_per_task: 15
  max_gate_rounds: 3
  gate_rounds_used: 0

tasks:
  - id: T1
    title: <short title>
    status: REVIEW          # PENDING|READY|RUNNING|REVIEW|REWORK|INTEGRATION|INTEGRATED|DONE|BLOCKED
    iteration: 2
    infra_retries: 0
    branch: exec/T1-r2
    worktree: <worktree path under worktrees_root>
    depends_on: [T3]
    areas: [src/auth]       # affected areas — for conflict re-check
    resets: []             # iterations at which a Strategy Reset was performed
    agent: senior-developer/backend

blockers:
  - id: B1
    task: T2               # or loop
    category: EXTERNAL     # IMPLEMENTATION|REVIEW|PLAN|EXTERNAL
    description: <essence>
    reported_by: reviewer
    event_id: 40
    since: <ISO-8601>
```

Fill rules:

- All fields are mandatory. Not-applicable — `null` with a comment.
- `worktrees_root` — a directory outside the user's repository; changing the project's
  .gitignore is not required.
- `blockers` — only active blockers. Resolved blockers are removed from the list;
  history remains in log.md.
- DONE tasks remain in `tasks` until the end of the cycle (needed for dependency
  checks).

## 4. log.md format

Append-only. One line — one event:

```text
<event_id> | <ISO-8601> | <loop|task-id> | <EVENT> | <detail>
```

Examples:

```text
12 | 2026-11-01T12:30Z | T1 | TRANSITION | REVIEW→REWORK | iter=2 | reason: 1 BLOCKING remark
13 | 2026-11-01T12:35Z | T2 | BLOCKER_REPORTED | category=EXTERNAL | by=coder
14 | 2026-11-01T12:40Z | loop | PLAN_UPDATED | v2 | changed: T3, T4 | reason: missed dependency
15 | 2026-11-01T12:45Z | T1 | INFRA_RETRY | attempt=2 | reason: session died without Report
16 | 2026-11-01T13:00Z | loop | APPROVAL | by user
```

Mandatory events: READINESS_PASSED, APPROVAL, APPROVAL_DENIED, PAUSE_REQUEST,
CANCEL_REQUEST, FORCED_STOP, PLAN_UPDATED, TASK_UPDATED, TRANSITION, INFRA_RETRY,
BLOCKER_REPORTED, UNBLOCK, GATE_ROUND, GATE_RESULT, PAUSED, RESUMED, CANCELLED, GIT_OP,
RECOVERY, ROLLBACK, RECOVERY_FAILED.

`event_id` — a monotonic integer counter within the cycle: `last_applied_event_id + 1`.
History in log.md is not edited or deleted.

## 5. Write protocol (WAL)

Every state mutation — strictly by steps, without exceptions:

1. Read `state.yaml` and the tail of `log.md`.
2. Check: events with `event_id > last_applied_event_id` — an incomplete mutation; close
   it per section 6 before any other action.
3. Integrity check: no task is in two active statuses; worktrees and branches of active
   tasks exist; git state matches state.yaml.
4. Check the transition guard per `state-machine.md`. Guard not satisfied — stop, event
   with the reason, route by the blocker classification.
5. Write the event to `log.md`: new `event_id` = `last_applied_event_id + 1`.
6. Write `state.yaml` in full, including `last_applied_event_id` = new id and `updated`.
7. Re-read `state.yaml`, verify `last_applied_event_id` and the changed fields.
   Discrepancy — stop, recovery per section 6.

The order is mandatory: log first, state second. The log entry contains everything
needed to rebuild state.

## 6. Recovery

1. Read `state.yaml`, `log.md`.
2. Compare `last_applied_event_id` with the last `event_id` in log.md.
3. Match — consistent, continue.
4. log.md has events with `event_id > last_applied_event_id` — an incomplete mutation:
   re-check the transition guard from the event; satisfiable — rebuild `state.yaml`
   from the event; guard no longer holds — write a compensating ROLLBACK event and
   return state to `last_applied_event_id`.
5. `state.yaml` is corrupted or unreadable — recover from `log.md` starting at the last
   consistent event; the volume of recovery and the cause — a RECOVERY event in log.md.
6. Unresolvable discrepancy (no data to rebuild) — cycle BLOCKED, RECOVERY_FAILED
   notification with the list of discrepancies, user decision.

## 7. Ownership rules

| File | Owner |
|---|---|
| `state.yaml`, `log.md`, `index.md`, `plan-history/`, `task.md` | Orchestrator |
| `plan.md` — content | Planner |
| `plan.md` — lifecycle (creation, archiving, `plan_version`) | Orchestrator |
| `coder-rN.md` | Coder of the current attempt |
| `reviewer-rN.md` | Reviewer |
| `integration.md` | Integration Agent |
| `reset-rN.md` | Planner |
| `gate/*.md` | QA / Gate Reviewer of the corresponding round |

- Orchestrator does not edit subagents' files.
- Subagents do not write to `state.yaml` or `log.md`. `plan.md` is written only by
  Planner; archiving into `plan-history/` and the `plan_version` bump are performed by
  Orchestrator (section 2).
- An owner violating another's file is a protocol error.

## 8. index.md

A registry of all cycles: `<plan-id> | status | working branch | created | completed`.
Orchestrator updates it on creation, cycle status change, and completion.
Used by commands to find the active cycle.

## 9. Checks on read

Every mutation command starts with step 0:

1. Read `index.md`, `state.yaml`, the tail of `log.md`.
2. Perform the consistency check per section 6.
3. Close incomplete mutations before any command action.

`/status` — read only; checks are performed, no mutations.