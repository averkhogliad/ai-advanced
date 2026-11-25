# Dev Loop Commands

## Metadata

- id: `dev-loop-commands`
- version: 3
- owner: Orchestrator
- scope: behavior of cycle control commands and notification formats
- required: `../references/state-schema.md`
- references: `../references/state-machine.md`, `../references/git-lifecycle.md`, `../roles/orchestrator.md`, `../workflows/dev-loop.md`, `plan.md`
- related: none
- status: approved

## General rules

1. One mutation command at a time. `/dev-loop status` — read, no restrictions.
2. Loading: `references/state-schema.md` is required for every command. State-machine
   and Git-lifecycle are required only by the mutation commands that use them, per
   `SKILL.md`, section 4.1. The `references:` entry for `roles/orchestrator.md` is
   informational; the Loop loading policy loads Orchestrator as the command executor.
   Inline references to state, Git, or report rules do not expand the mandatory
   context.
3. Step 0 of every mutation command: read `index.md`, `state.yaml`, the tail of
   `log.md`; consistency check and closing of incomplete mutations by the recovery
   protocol (`state-schema.md`, sections 6 and 9).
4. Mutation commands run in the active Orchestrator session; when no active session
   exists (PAUSED, BLOCKED, cycle inactive) the command opens a new one.
5. Every transition is recorded by the WAL protocol (`state-schema.md`, section 5).
6. Invocation contract — `SKILL.md`, section 2.1. This file defines command behavior,
   not the invocation path.
7. The behavior of `/dev-loop plan` is owned by `plan.md`; this file does not
   restate it.

## /dev-loop exec `<task-statement>`

Alias: the bare `/dev-loop <task-statement>` — the `exec` subcommand is implied.

Argument: a file path or inline text. For a path — verify the file exists and is
accessible before the Readiness Check. Missing/inaccessible → reject with a reason;
step 2 is not performed.

| # | Step | Actor | Outcome |
|---|---|---|---|
| 1 | Registry: does an active cycle exist? No → step 2. A cycle in status PLANNED → continuation branch (below). Any other status → reject: plan_id + link to `/dev-loop status` | Orchestrator | — |
| 2 | Organizational Readiness Check: repository accessible; git correct; working dir and branch determined; no uncommitted changes; `worktrees_root` available for worktree creation; `.execution/` writable | Orchestrator | Failure → report with the list of unresolved items; cycle is not created |
| 3 | Substantive Readiness Check: goal, requirements, result, acceptance criteria, constraints, risks — complete and consistent | Planner | Material gaps → a list of clarifications to the user; cycle is not created |
| 4 | Create `.execution/<plan-id>/` (state.yaml status READY, log.md, index.md entry), event READINESS_PASSED | Orchestrator | — |
| 5 | Approval request: show the final task statement (goal, result, criteria, risks and mitigations), wait for explicit consent | Orchestrator | Refusal → delete the cycle structure, APPROVAL_DENIED notification. Cycle is not created |
| 6 | Approval received → event APPROVAL, status PLANNING | Orchestrator | — |
| 7 | Execution Plan into `plan.md` by the planning provider resolved from `dev-loop/config.yaml` (registry and contracts: `../providers/index.md`; the resolved provider is fixed in `state.yaml` as `planning_provider`) | Planner | Problem requiring the user → step 8; plan ready → step 9 |
| 8 | Status BLOCKED, notification with the reason | Orchestrator | User decision → `/dev-loop resume` |
| 9 | Create the working branch `exec/<plan-id>`; status RUNNING; PLAN_READY notification (plan, subtasks, dependencies, parallelization, number of coders) | Orchestrator | Then — Workflow `workflows/dev-loop.md` |

Continuation branch (step 1: a cycle in status PLANNED, created by `/dev-loop plan`):

1. The plan is already approved and present (`plan.md`, PLAN_READY sent); Approval is
   not requested again.
2. Create the working branch `exec/<plan-id>`; status PLANNED → RUNNING; PLAN_READY
   is not repeated (informational event only).
3. Then — Workflow `workflows/dev-loop.md`.

## /dev-loop plan `<task-statement>`

Planning only, without execution. The command behavior is owned by
`plan.md`; loading per `SKILL.md`, section 4.1.

## /dev-loop status

Read, always available, no mutations. Output:

- cycle status, `plan_version`, `gate_rounds_used`;
- task table: ID, status, iteration, session, agent, `current_step`, `last_heartbeat`
  (from `state.yaml` and the active session's `*-rN-s<seq>.state.yaml`);
- active agents; blockers from state.yaml;
- last 10 events of log.md;
- git: working branch, active worktrees and task branches.

No active cycle — a list of completed ones from `index.md`.

## /dev-loop pause

Preconditions: status RUNNING or GATE. Otherwise reject with a reason.

1. Event PAUSE_REQUEST.
2. Do not launch new tasks.
3. To active agents — a stop signal: finish the current step, commit WIP, stop. Stop
   timeout 2 minutes (configurable) → forced stop, event FORCED_STOP. Worktrees and
   uncommitted changes are preserved.
4. Check: no pending Git operations, worktrees match state.yaml.
5. Do not mutate task statuses. `paused_from` = current status.
6. Status PAUSED, event PAUSED, notification: stopped tasks, preserved worktrees.

## /dev-loop resume

Preconditions: status PAUSED or BLOCKED. Otherwise reject.

1. Consistency check (`state-schema.md`, section 6): discrepancy → recovery; not
   resolvable → stay in the current status, RECOVERY_FAILED notification with the list,
   user decision.
2. For BLOCKED: no active blockers in state.yaml; removal is recorded by UNBLOCK
   events; if needed the plan is reassembled by Planner (vN+1). Blockers remain with no
   executable tasks → reject with the list.
3. Status → RUNNING (for PAUSED — `paused_from` RUNNING/GATE; from BLOCKED always
   RUNNING).
4. Incomplete tasks: status RUNNING preserved, iteration preserved. New coder sessions,
   input — the full `coder-rN.md` of the current attempt (resume of the same attempt).
5. Event RESUMED, notification: resumed tasks, blockers, gate round.

## /dev-loop cancel

Preconditions: cycle exists, status is not CANCELLED and not COMPLETED.

1. Event CANCEL_REQUEST.
2. Stop agents: as in `/dev-loop pause`, the same timeout. From PLANNED there are no
   agent sessions; only the cycle structure is removed.
3. Do not start new Git operations; complete started ones.
4. Preserve uncommitted changes: WIP commit into the task branch — by the coder on
   stop, otherwise by Orchestrator on cleanup. Do not lose uncommitted changes.
5. Delete only the cycle's worktree directories per the state.yaml list. Task branches
   with commits are preserved (attempt results are in them). The working branch is
   preserved.
6. Do not touch user resources: own ones — only per the state.yaml list.
7. Status CANCELLED, event CANCELLED, final notification: preserved branches, deleted
   worktrees, working branch state. Rollback is not performed.

## Notification format

```text
LOOP <plan-id> | <status> | <EVENT>
<essence, 1–3 lines>
Action required: <no | what is required from the user>
```

Mandatory notification events:

| Event | When | Action required |
|---|---|---|
| APPROVAL_REQUEST | final task statement shown | yes: consent or refusal |
| APPROVAL_DENIED | Approval refused, structure deleted | no |
| PLAN_READY | plan shown: subtasks, dependencies, parallelization | no, informational |
| TASK_STARTED | a subagent starts a task: task id, role/specialization, attempt, session | no, informational |
| ATTEMPT_COMPLETE | an attempt finishes: task id, role, outcome (`done|failed|blocked`), brief of what was done | no, informational |
| TASK_BLOCKED | task BLOCKED: category, what to decide | yes on PLAN/EXTERNAL |
| LOOP_BLOCKED | no executable tasks, list of blockers | yes |
| GATE_RESULT | QA and Gate Reviewer verdicts, round | yes on remarks |
| COMPLETED | cycle finished: branch, task commits, gate round, base-branch finalization result | no |
| PAUSED / RESUMED | state, active tasks | no |
| CANCELLED | preserved/deleted, branches | no |
| RECOVERY_FAILED | check discrepancies, decision | yes |

`TASK_STARTED` and `ATTEMPT_COMPLETE` are per-task, informational. They accompany the
progress table (`orchestrator.md`, responsibility 10) on each dispatch and each attempt
completion. `ATTEMPT_COMPLETE` carries the outcome and a one-line brief from the
Report; it is not a substitute for the review verdict or the Gate.

A material change to requirements, architecture, or scope is always accompanied by
TASK_BLOCKED or LOOP_BLOCKED with category PLAN and Action required. Clarifications
within the original requirements do not require a blocker. Silent scope expansion in
notifications is prohibited.
