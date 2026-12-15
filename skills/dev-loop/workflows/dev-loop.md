# Workflow: Dev Loop

## Metadata

- id: `dev-loop`
- name: Dev Loop
- purpose: managed execution of an approved task statement through specialized agents with verifiable results
- version: 10
- scope: cycle execution from the RUNNING status to a terminal state
- owner: Orchestrator
- participants: Orchestrator, Planner, Coder, Reviewer, Integration Agent, Gate QA, Gate Reviewer
- required: `../commands/index.md`, `../references/state-schema.md`, `../references/state-machine.md`, `../references/agent-contracts.md`, `../references/git-lifecycle.md`
- references: `../roles/orchestrator.md`
- related: none
- loading: Orchestrator loads this Workflow at `PLANNING → RUNNING`; the role contract is informational here. Follow `../SKILL.md`, section 4.

## Preconditions

Entry into the Workflow — a cycle in the RUNNING status, created by the `/dev-loop exec`
command (`../commands/index.md`): the full pipeline, or the continuation branch from a
cycle planned by `/dev-loop plan` (status PLANNED). Before the first dispatch step
Orchestrator checks:

| # | Condition | Check | On failure |
|---|---|---|---|
| 0 | Pending restart requests are applied first | `restart-requests --op list` (`state-schema.md`, section 4b); for every entry, run the INFRA_RETRY routing (STEP_02.4) and `--op clear` | a request that hits the cap → STEP_06 |
| 1 | The cycle exists, status RUNNING, Approval received | `state.yaml`, APPROVAL event in log.md | The Workflow is not executed |
| 2 | `state.yaml` is consistent with `log.md` | WAL check (`state-schema.md`, section 6) | Recovery; not resolvable → RECOVERY_FAILED, user decision |
| 3 | The working branch `exec/<plan-id>` exists | git | RECOVERY_FAILED |
| 4 | `worktrees_root` (fixed in state.yaml at cycle creation for a new cycle, or by the `ROOT_RESOLVED` event at the exec continuation branch for a cycle planned by `/dev-loop plan`; resolution — `state-schema.md`, section 3a) exists and is writable | filesystem | LOOP_BLOCKED, category EXTERNAL |

## Inputs

| Input | Format | Mandatory | Source |
|---|---|---|---|
| Task statement and plan | `plan.md` | yes | Planner, via `/dev-loop exec` |
| State | `state.yaml` | yes | Orchestrator |
| History | `log.md` | yes | Orchestrator |
| Tasks | `tasks/<ID>/task.md` | yes | Orchestrator (from the plan) |
| Agent reports | `## Report` sections per the contracts | yes, as it goes | subagents |

A missing mandatory input → halt and escalate; filling gaps autonomously is prohibited.

## Outputs

| Output | Format | Correctness criterion |
|---|---|---|
| Working-branch commits | one squash commit per task, after tests and review | `git-lifecycle.md`, section 4 |
| `state.yaml` | consistent with `log.md` | WAL check |
| `log.md` | append-only, continuous event_id | `state-schema.md`, section 4 |
| Reports | per `agent-contracts.md` | all mandatory fields |
| User notifications | per `../commands/index.md` | every change requiring a decision is accompanied by Action required |

## Execution Algorithm

The dispatch loop is explicit: STEP_01 → STEP_02 repeat until an exit condition
(STEP_07, STEP_08) holds. Transitions only by the step tables.

### STEP_01 — Dispatch

- Actor: Orchestrator
- Input: `state.yaml`, `plan.md`
- Actions:
  1. Compute the dispatch round with
     `node <skill-dir>/scripts/dev-loop-op.mjs dispatch-plan --repo <repo> --plan <id>`:
     dependency promotions (PENDING → READY candidates), slot and `areas` filtering,
     rejected entries with machine reasons and a route hint. The slots/areas/deps
     calculations are not repeated by hand.
  2. Apply the promotions with
     `node <skill-dir>/scripts/dev-loop-op.mjs dispatch-apply --repo <repo> --plan <id> --op promote --tasks <csv>`;
     every task is one WAL transition (`PENDING → READY`). A repeated round re-reads
     `dispatch-plan`; an already promoted task is refused `bad_from`.
  3. For each candidate of the round: create the task branch and the worktree by
     `worktree-add` (`git-lifecycle.md`, section 2a; a refusal makes the task BLOCKED,
     category EXTERNAL) and apply the launch with
     `node <skill-dir>/scripts/dev-loop-op.mjs dispatch-apply --repo <repo> --plan <id> --op launch --task <id> --branch <branch> --worktree <path>`
     (guards `slot_free`, `areas_clear`, `branch_template`; `iteration` = 1 on first
     entry, preserved on re-entry; `session` = 1 on first entry, +1 on re-entry;
     `infra_retries` = 0). The task's domain
     and specialization are resolved inside the coder session by the session
     role-routing rule; the Loop does not read or validate an executor-specialization
     attribute. Then launch a Coder session with the replay context
     (`agent-contracts.md`, section 3).
  4. Write the dispatch record (`agent-contracts.md`, section 12, rule 2) and, at
     workflow entry, start the watchdog (`state-schema.md`, section 4a; `roles/orchestrator.md`, 5a).
     Send `TASK_STARTED` through
     `node <skill-dir>/scripts/dev-loop-report.mjs notify --event TASK_STARTED
     --repo <repo> --plan <plan-id> --status RUNNING --line <task facts> --with-progress`
     (the essence lines are the agent's arguments).
- Check: every transition by the operation guard/WAL; the branch and worktree exist;
  `task.md` is created; the dispatch record exists; after a crash between dispatch
  calls the round is recomputed by `dispatch-plan` (a partial promote/launch is visible
  in state.yaml).
- Transitions:
  - candidates launched or active tasks exist → STEP_02
  - no executable tasks, all incomplete are BLOCKED → STEP_07
  - all tasks DONE → STEP_08

### STEP_02 — Wait and route results (active audit)

- Actor: Orchestrator
- Mode: active audit (poll). After STEP_01 the Orchestrator does not suspend itself
  awaiting a child-completion notification — a child session that dies silently
  never delivers one (the failure mode of the 2026-12-09 cycle: 78 minutes of
  silence). Instead the Orchestrator retains its active phase and audits liveness
  on a fixed cadence (vocabulary: `agent-contracts.md`, section 14).
- Capability requirements (vocabulary: `agent-contracts.md`, section 14):
  - child sessions run asynchronously, so the Orchestrator keeps its active phase
    while they run;
  - a wait primitive exists — a call that idles `poll_interval_sec` without a
    model request.
  Degrade (recorded through `dev-loop-wal.mjs append`, never silent): no wait
  primitive → the phase ends after dispatch and resumes on the wake-up sources the
  runtime does deliver (passive wait; `pending-restart.json` and the watchdog keep
  their roles); synchronous-only child launch → every launch call must be bounded,
  and a call that reaches its limit routes exactly like verdict `stale` below.
- Poll loop:
  1. `node scripts/dev-loop-fs.mjs liveness-check --repo <repo> --plan <id>` —
     one JSON line with a `verdict` per RUNNING task and per active gate
     session (`agent-contracts.md`, section 12, rule 4).
  2. For every child-completion notification that has arrived since the last
     tick (an event, a message, or the return of a synchronous call), classify
     and handle per the table below (1–4).
  3. For every task whose `verdict` is `stale` or `missing_first_beat` —
     confirm by reading the session's `*-s<seq>.state.yaml` facts (mtime,
     `status:`, `last_heartbeat`); on confirmation record
     `SESSION_INTERRUPTED` through `dev-loop-wal.mjs append` + a
     `pending-restart.json` entry
     (`state-schema.md`, section 4b) and run the INFRA_RETRY routing (4);
     on rejection, record the false positive through `dev-loop-wal.mjs append` and
     continue.
  4. Pause `poll_interval_sec` (`dev-loop/config.yaml`; default 75 in
     `config.defaults.yaml`; tuning, not planning) through the wait primitive; cap the
     total poll window at `max_poll_lifetime_min` (default 25). On cap — update the
     in-flight state in `state.yaml` through
     `dev-loop-wal.mjs apply-state`, delete `command-launch.marker` with
     `dev-loop-wal.mjs marker --op delete` (a deliberate suspension is not a silent death;
     `state-schema.md`, section 4c), leave `pending-restart.json` as the
     resumption handoff, and end the active phase. The next wake-up (user
     message, watchdog exit-2, or a belated child-completion notification)
     re-enters at Preconditions, step 0, and applies the pending restart.
- Classification and handling of a finished session (the transition is applied by
  `dev-loop-op.mjs transition`; the evidence is the attempt's report file):
  after the classification, send `ATTEMPT_COMPLETE` through
  `node <skill-dir>/scripts/dev-loop-report.mjs notify --event ATTEMPT_COMPLETE
  --repo <repo> --plan <plan-id> --status RUNNING --line <task id, role, outcome, brief>
  --with-progress` (the brief comes from the Report, not a log dump).
  Before classifying a Coder Report, run `node scripts/dev-loop-op.mjs report-check
  --repo <repo> --plan <plan-id> --role coder --task <ID> --iteration <N>`. Items 1-3
  apply only at `valid:true`; `valid:false` or `present:false` is recorded as not
  verified and routed as a blocker per `agent-contracts.md`, section 1, rule 10
  (`recovery`).
  1. **Coder `done`** → `transition --plan <plan-id> --task <ID> --to REVIEW --clause
     coder_done --evidence <coder-rN.md>`; launch a Reviewer session → STEP_03.
  2. **Coder `failed`** → `transition --plan <plan-id> --task <ID> --to REWORK --clause
     coder_failed --evidence <coder-rN.md>`; guard `iteration < max` is enforced by the
     command. Guard not satisfied → `transition --plan <plan-id> --task <ID> --to BLOCKED
     --clause iteration_limit --evidence ...` → STEP_06.
  3. **Coder `blocked`** → record the blocker
     (`apply-state --append blockers --event BLOCKER_REPORTED`) and then
     `transition --plan <plan-id> --task <ID> --to BLOCKED --clause coder_blocked
     --evidence <coder-rN.md>`; category PLAN → Planner triage (step 6.1); EXTERNAL → STEP_06.
  4. **Session died without a Report / tool unavailable / verdict `stale` or
     `missing_first_beat` confirmed** → `retry-check --plan <plan-id> --task <ID>` decides:
     allowed → record `pending-restart.json` (if not already), restart the session and
     apply `transition --plan <plan-id> --task <ID> --to RUNNING --clause infra_retry
     --evidence <SESSION_INTERRUPTED event:<id>>` (event INFRA_RETRY, iteration unchanged,
     `session` +1, cap from
     `budget.max_infra_retries`); cap exhausted → record an EXTERNAL blocker and apply
     `transition --plan <plan-id> --task <ID> --to BLOCKED --clause infra_exhausted
     --evidence ...` → STEP_06. A
     watchdog exit-2 report (`agent-contracts.md`, section 12) enters the same route: it
     is a wake-up, not a decision — the watchdog itself never decides.
- Transitions: after handling all available reports and liveness verdicts → STEP_01.

### STEP_03 — Task review

- Actor: Reviewer (independent session)
- Input: `task.md`, the attempt's commits, the Coder's Report section
- Before using the verdict, run `node scripts/dev-loop-op.mjs report-check --repo <repo>
  --plan <plan-id> --role reviewer --task <ID> --iteration <N>`; the transitions below
  apply only at `valid:true`; `valid:false` or `present:false` goes through the rule 10
  blocker route (`agent-contracts.md`, section 1).
- Transitions by verdict (`agent-contracts.md`, section 5), applied by
  `dev-loop-op.mjs transition` with the reviewer file as evidence:
  - `pass` → `transition --plan <plan-id> --task <ID> --to INTEGRATION --clause
    review_pass --evidence tasks/<ID>/reviewer-rN.md` → STEP_05
  - `rework` → guard `iteration < max`; at `iteration` = 5 or 10 a Strategy Reset first
    (record `resets[]` before the transition): `transition --plan <plan-id> --task <ID>
    --to REWORK --clause review_rework --evidence tasks/<ID>/reviewer-rN.md`; → STEP_04;
    guard not satisfied → `transition --plan <plan-id> --task <ID> --to BLOCKED
    --clause iteration_limit --evidence ...` → STEP_06
  - `blocked` → record the blocker, then `transition --plan <plan-id> --task <ID>
    --to BLOCKED --clause review_blocked --evidence ...`; category PLAN/EXTERNAL → STEP_06

### STEP_04 — REWORK: a new attempt

- Actor: Orchestrator (Planner — on triage and Reset)
- Actions: a new task branch from the HEAD of the working branch; apply
  `transition --plan <plan-id> --task <ID> --to RUNNING --clause default --branch
  <exec/<id>-rN+1> --worktree <path>`
  (`iteration` +1, `session` = 1, `infra_retries` = 0); a new Coder session with the
  replay context: `task.md`, remarks, `reset-rN.md` if present.
- Transition: → STEP_02.

### STEP_05 — Integration

- Actor: Orchestrator; Integration Agent on conflict
- Preconditions, checked read-only by
  `node <skill-dir>/scripts/dev-loop-fs.mjs integration-check --repo <repo> --plan
  <plan-id> --task <ID>` (`git-lifecycle.md`, section 4); not met → no staging, the
  returned `git_op` with the reason is appended as a `GIT_OP` event, routing by
  blocker classification. The command refuses a wrong checkout, a non-empty staging
  area, a worktree change outside `.execution/**`, and a missing/non-pass verdict:
  1. Staging is empty and the tree matches the cycle state (no foreign staged changes
     to mix the merge into).
  2. The task's review verdict `verdict: pass` exists on file —
     `tasks/<ID>/reviewer-rN.md`. Staging without it is a process defect; the
     `GIT_OP` of staging and of the commit carries `verdict_ref` to that file.
- Actions (strictly per `git-lifecycle.md`, section 4):
  1. `integration-merge --plan <plan-id> --task <ID>` — staged squash-merge of the
     task branch; the returned `git_op` carries `verdict_ref` and `files=N`.
  2. Conflict → the command exits 3 with `conflicts[]` and a conflict-fact `GIT_OP`;
     Integration Agent in a separate session: `resolved` → `integration-merge --op
     clear-conflict` (guarded return of the staged set to HEAD), repeat the merge,
     to step 3; `unresolved` (PLAN) → task BLOCKED → STEP_06. The script never
     resolves a conflict.
  3. Tests of the affected scope on the staged state.
  4. Red → `reset-staged` (only staged paths, unstaged changes stop it); Planner
     triage: the task's scope → `transition --plan <plan-id>
     --task <ID> --to REWORK --clause tests_red --evidence <integration.md>` (STEP_04);
     PLAN outside authority or iteration limit → record the blocker and `transition
     --plan <plan-id> --task <ID> --to BLOCKED` (STEP_06).
  5. Green → `transition --plan <plan-id> --task <ID> --to INTEGRATED --clause
     staged_green --evidence <integration.md>`.
  6. Integration review (narrow scope, separate Reviewer session): `pass` →
     `integration-commit --plan <plan-id> --task <ID>`; the commit subject comes from
     `integration_subject`, the body is normative (`task`, `attempt`, `plan`,
     `verdict`), the `GIT_OP` carries `verdict_ref`; `transition --plan <plan-id>
     --task <ID> --to DONE --clause integration_pass --evidence <reviewer-rN.md|
     GIT_OP event:<id>>`, remove the worktree and the task branch by the guard script
     (`worktree-remove`, `branch-delete`; unmerged task branches are kept), GIT_OP
     events with `verdict_ref: tasks/<ID>/reviewer-rN.md` → STEP_01; `fail` →
     `reset-staged`; Planner triage → `transition --plan <plan-id> --task <ID> --to
     REWORK --clause integration_fail` (STEP_04) or BLOCKED (STEP_06).
- Check: the working branch after step 6 contains only verified commits.

### STEP_06 — Blocker routing

- Actor: Orchestrator (executes the table), Planner (category PLAN)
- Actions:
  1. Blocker into `state.yaml` through
     `dev-loop-wal.mjs apply-state --append blockers --event BLOCKER_REPORTED`,
     then the `TASK_BLOCKED` notification through
     `dev-loop-report.mjs notify --event TASK_BLOCKED --repo <repo> --plan <plan-id>
     --status <cycle status> --line <category, what to decide>` (Action required on
     PLAN/EXTERNAL; `--action-required` states the concrete decision).
  2. PLAN within Planner authority: plan vN+1 by the protocol (`state-schema.md`,
     section 2). Affected tasks: stop the agent sessions (stop protocol), transition to
     REWORK with the rewritten `task.md`; staged changes are reset. DONE is not
     rewritten — the rollback of completed work is a follow-up task. → STEP_01.
  3. PLAN outside authority, EXTERNAL, or iteration limit: task BLOCKED (terminal on
     PLAN/limit; return via UNBLOCK on EXTERNAL) → STEP_01.
- Rule: when plan and implementation problems coincide, PLAN first.

### STEP_07 — LOOP_BLOCKED

- Actor: Orchestrator
- Entry condition: incomplete tasks exist, all are BLOCKED, none are executable.
- Actions: apply `transition --plan <plan-id> --level loop --to BLOCKED --clause no_executable` (guard
  `no_executable` requires every incomplete task BLOCKED and no RUNNING task; the loop
  blocker is recorded first and `blocked_from` is written atomically), event,
  `LOOP_BLOCKED` notification with the list of blockers through
  `dev-loop-report.mjs notify --event LOOP_BLOCKED --repo <repo> --plan <plan-id>
  --status BLOCKED --line <blockers>` (Action required). Tasks with
  status RUNNING are suspended by the cycle-status rules; task statuses are not mutated.
- Exit: `/dev-loop resume` after blockers are cleared (UNBLOCK events); `resume-target`
  resolves the origin and `transition --plan <plan-id> --level loop --to RUNNING --clause default`
  applies the return → STEP_01.

### STEP_08 — GATE

- Actor: Orchestrator; Gate QA and Gate Reviewer — parallel independent sessions
- Actions:
  1. Status GATE; `gate_rounds_used` +1; GATE_ROUND event.
  2. In parallel: a Gate QA session (`gate/qa-rN.md`) and a Gate Reviewer session
     (`gate/reviewer-rN.md`). Identical input; they do not see each other's reports
     before issuing verdicts; they do not modify the working directory.
  3. Failure of one Gate session → infra-retry of that session per STEP_02.4; the other
     is not restarted.
  4. Wait for both verdicts.
  5. Before comparing verdicts, check both files: `node scripts/dev-loop-op.mjs
     report-check --repo <repo> --plan <plan-id> --role qa --iteration <N>` and
     `... --role gate-reviewer --iteration <N>`. `both pass` applies only when both are
     `valid:true`; `valid:false` or `present:false` goes through the rule 10 blocker
     route (`agent-contracts.md`, section 1) without a verdict comparison.
- Transitions:
  - both `pass` → STEP_09
  - any `fail` (BLOCKING present) → STEP_10

### STEP_09 — COMPLETED

- Actions: check the Completion Criteria; perform post-cycle finalization
  (`git-lifecycle.md`, section 8) through `dev-loop-fs.mjs finalize`, by phases:
  - `squash`: `finalize --strategy squash --phase stage` (checkout base, staged
    squash-merge) → run the full verification suite on the staged state (agent) →
    green: `finalize --strategy squash --phase commit [--return-to ...]`; red:
    `finalize --strategy squash --phase reset [--return-to ...]`.
  - `merge-no-ff`: `--phase stage` → suite → green: `--phase commit`; red:
    `--phase abort`.
  - `pr`: one `finalize --strategy pr` call pushes the working branch and returns
    `next:"create-pr"`; the PR is created by the agent via the platform tooling (the
    script never creates it).
  - `noop`: `finalize --strategy noop` as the marker; no git operation; `index.md`
    records `not merged (noop)`.
  On a conflict or red tests finalization is recorded as a failed `GIT_OP`, the
  staged state is reset or the merge is aborted, and the escalation is routed as a
  PLAN/EXTERNAL block outside the cycle; it never rewrites history. Final
  `COMPLETED` notification through
  `dev-loop-report.mjs notify --event COMPLETED --repo <repo> --plan <plan-id>
  --status COMPLETED --line <working branch, task commits, gate round, base-branch result>`
  (working branch, task commits, gate round, and the `base_branch` commit after
  finalization, if performed). Terminal state. Remaining temporary
  resources: task branches and worktrees of DONE tasks were handled at STEP_05.6;
  unmerged task branches are kept as evidence (the terminal `GIT_OP` carries
  `task_branches=<list>`); the working branch and `.execution/` are preserved.

### STEP_10 — Follow-up

- Actor: Planner; launch — Orchestrator
- Guard: `gate_rounds_used < max_gate_rounds` (`gate_rounds_lt_max` in code)
- Actions:
  1. Planner analyzes the BLOCKING remarks of Gate QA and Gate Reviewer: follow-up tasks into
     the plan (vN+1, PLAN_UPDATED, traceability to the original requirements). MINOR/INFO
     do not generate tasks.
  2. Status GATE → RUNNING: `transition --plan <plan-id> --level loop --to RUNNING --clause follow_up
     --evidence <PLAN_UPDATED event:<id>>`; `GATE_RESULT` notification through
     `dev-loop-report.mjs notify --event GATE_RESULT --repo <repo> --plan <plan-id>
     --status RUNNING --line <remarks, follow-up tasks>` (remarks, created follow-up tasks).
  3. Follow-up tasks go through the full cycle STEP_01–STEP_06.
  4. After their DONE → a new full Gate (STEP_08): every round checks the entire
     integrated result.
- Guard not satisfied → `transition --plan <plan-id> --level loop --to BLOCKED --clause rounds_exhausted`
  (STEP_07, escalation: rounds exhausted).

## Completion Criteria

COMPLETED is set only when all hold simultaneously:

1. All plan tasks (including follow-up) have status DONE.
2. The last round's Gate: Gate QA `pass` and Gate Reviewer `pass`, no BLOCKING remarks.
3. All transitions are recorded in `log.md`; `state.yaml` is consistent
   (`last_applied_event_id` = the last event).
4. The working branch contains one verified commit per task.
5. Temporary task branches and worktrees are deleted; the COMPLETED notification is
   sent.
6. Post-cycle finalization is reported: either `base_branch` contains the squash
   commit integrating the working branch, or a failed `GIT_OP` with the reason
   (conflict/red tests/user changes) is recorded and escalated outside the cycle.

Completing the last step in order does not mean completion unless all criteria hold.

## Error Handling and Escalation

| Error class | Responsible | Actions | Retries | Escalation |
|---|---|---|---|---|
| Transition guard not satisfied | Orchestrator | Stop the transition; event with the reason; route by classification | none | by category |
| Agent session died without a Report | Orchestrator | infra-retry of the same attempt | cap `budget.max_infra_retries` (default 2) per attempt | BLOCKED, EXTERNAL |
| Coder cannot continue | Coder | Blocker section of the report | — | PLAN → Planner; EXTERNAL → user |
| Repeated task failures | Planner | Strategy Reset at iterations 5 and 10 | cap `max_iterations_per_task` = 15 | BLOCKED after exhaustion |
| Git conflict | Integration Agent | Resolution in the task branch | — | unresolved → PLAN |
| state.yaml corruption | Orchestrator | Recovery from `log.md` (WAL) | 1 attempt | RECOVERY_FAILED → user |
| Contradiction or incompleteness in the Loop instructions themselves | any agent | Stop execution of the affected part; record the problem; do not fix autonomously | none | user as the process owner |

General rules:

1. After an error requiring a halt or escalation, continuation is prohibited.
2. Exceeding any cap is a terminal route, not "one more attempt".
3. All errors are recorded by events in `log.md` with the actual causes.
4. Control commands (`/dev-loop pause`, `/dev-loop resume`, `/dev-loop cancel`) act from any step;
   their behavior is defined in `../commands/index.md` and is not overridden by this
   Workflow.