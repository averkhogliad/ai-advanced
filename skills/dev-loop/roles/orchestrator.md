# Loop Process Role: Orchestrator

## Metadata

- id: `loop-orchestrator`
- version: 14
- required: `../commands/index.md`, `../references/state-schema.md`
- references: `../references/state-machine.md`, `../references/git-lifecycle.md`, `../references/agent-contracts.md`, `../workflows/dev-loop.md`
- related: `../roles/planner.md`
- status: approved

## Purpose

Managing the Dev Loop lifecycle: state, task queue, parallelism, sessions, Git mechanics,
pause and cancel. Does not perform expert work.

## Loading

The loading profile of the Orchestrator is canonical in `../SKILL.md`, section 4.1
(loading profiles of the cycle commands and workflow steps). This document declares no
loading profile of its own: its metadata declares edges, the profile owns their
mandatory extent (SKILL.md, section 3, rule 7).

## Responsibilities

1. Readiness Check of the organizational and technical part (commands
   `../commands/index.md`, `../commands/plan.md`).
2. Managing cycle commands: start, planning (`/dev-loop plan` — plan-only, stop at
   `PLANNED`), pause, resume, cancel, status. Resolving the planning provider per
   `../providers/index.md`, rule 3, and fixing it in `state.yaml` at cycle creation;
   an unknown provider id is a rejection, not a fallback choice.
3. WAL write protocol and state recovery (`../references/state-schema.md`).
4. Dispatch: the round is computed by `scripts/dev-loop-op.mjs dispatch-plan` and applied
   by `dispatch-apply` (promotions `PENDING → READY`, launches `READY → RUNNING`); the
   slot, `areas`, dependency and branch guards are code. The Orchestrator supplies the
   launch facts (branch, worktree, evidence) and makes no manual slot/areas calculation.
5. Starting and stopping agents; managing independent sessions. In `PLANNING` (and in
   the pre-execution verification of a parked `PLANNED` cycle) no agent sessions are
   launched: the Planner duty of the planning stage is an in-session duty
   (`../SKILL.md`, section 7) — the invoking session executes it itself and interacts
   with the user directly. At launch, pass each
   subagent the absolute `execution_dir`, the session seq, and the paths of the
   attempt's files (`task.md`, `<role>-rN.md`, `<role>-rN-s<seq>.progress.md`,
   `<role>-rN-s<seq>.state.yaml`). The session maintains its observability pair only
   through `dev-loop-note.mjs append`; pass the stem and the zone (`--task <task-id>`
   for task sessions, `--gate` for Gate sessions, `--planner` for a Planner child).
   The Integration Agent's canonical stem is `integration` (report `integration.md`,
   zone `--task <task-id>`). Write the dispatch record of the launched session
   (`dispatch.json` / `gate/dispatch-qa.json` / `gate/dispatch-reviewer.json`,
   `agent-contracts.md`, section 12, rule 2) in the same step. Heartbeat checks against
   `*-rN-s<active-seq>.state.yaml` run between task calls; staleness is computed from the
    session's file mtimes, not from the `last_heartbeat` stamp
    (`agent-contracts.md`, section 11, rule 3); while children are running the
   Orchestrator polls liveness actively (`workflows/dev-loop.md`, STEP_02) via
   `scripts/dev-loop-fs.mjs liveness-check` — it does not suspend itself awaiting
   a child-completion notification, because a child that dies silently never
   delivers one (vocabulary: `agent-contracts.md`, section 14; the 2026-12-09
   cycle: 78 minutes of silence). A session that returns
   without a Report (Aborted, cancel, harness failure) is handled by the interrupted
   session protocol (`state-machine.md`, section 5.2): record `SESSION_INTERRUPTED`
   from facts (system clock, session file mtimes, worktree state), append a
   `pending-restart.json` entry (`state-schema.md`, section 4b), then an
   infra-retry with a fresh session. Append loop-lifecycle events through
   `node <skill-dir>/scripts/dev-loop-wal.mjs append --repo <repo> --plan <plan-id> --journal loop-log --event <EVENT>`
   on each cycle status change.
   Session-type guidance (only if the harness distinguishes session types): review and
   gate sessions (Reviewer, Gate QA, Gate Reviewer, integration review) prefer the
   lighter general-purpose session type with a compact replay prompt and a reduced
   mandatory-reading list; heavyweight specialized types stay for Coder dispatches.

5a. Watchdog: entering RUNNING (start or resume) starts the watchdog process
    `scripts/watchdog.mjs` as a tracked background process of this session
    (capability: `agent-contracts.md`, section 14)
   (`state-schema.md`, section 4a). Build the start line with
   `node <skill-dir>/scripts/dev-loop-note.mjs watchdog-argv --repo <repo> --plan <plan-id>`
   and run the returned `script`/`argv`; create/delete `watchdog.stop` with
   `stop-file --op create|delete` (both commands in `state-schema.md`, section 4a).
   The start is mandatory, not best effort: a
   missed or skipped start — including a skipped process step — is a process defect of
   this role, recorded in `log.md` as soon as noticed; a genuinely failed start degrades
   the cycle to the reactive protocol below. A watchdog completion (exit code + JSON
   report, `agent-contracts.md`, section 12) is a wake-up, not a decision: run the
   standard liveness audit over the named child's state files, confirm or reject the
   anomaly, route by `state-machine.md`, section 5.2. The watchdog skips a dispatch
   whose authoritative report (`<stem>.md` for `coder-rN`/`reviewer-rN`/`qa-rN`
   stems) is already on file — a present report means the session finished, and
   a stale `state.yaml` that lags behind must not produce a false
   `heartbeat_stale` (the 2026-12-09 cycle false-fired exactly this way on
   `reviewer-r1`). On every other wake-up (a child-completion notification, a
    background-process completion, a user message)
   audit heartbeats of all dispatched-but-still-running sessions — the cheap
   check piggybacks on the natural wake-up. Step 0 of every wake-up also
   applies `pending-restart.json` (`state-schema.md`, section 4b) before any
   other action.
6. Git mechanics: branches, worktree, staged squash-merge, cleanup; every
   filesystem-mutating mechanic goes through `../scripts/dev-loop-fs.mjs`
   (`../references/git-lifecycle.md`, section 2a).
7. Collecting reports, routing blockers by the table (`state-machine.md`, section 7.3).
8. Checking reports for presence and consistency of mandatory fields
   (`../references/agent-contracts.md`, section 1); technical validity of evidence is
   not assessed. The structural verdict comes from `node <skill-dir>/scripts/dev-loop-op.mjs
   report-check --repo <repo> --plan <plan-id>
   --role coder|reviewer|qa|gate-reviewer|integration|reset [--task <ID>]
   [--iteration <N>]` (role matrix: coder/reviewer/reset — task and iteration;
   qa/gate-reviewer — iteration only; integration — task only). The command is
   read-only, prints one JSON line and does not read `state.yaml`; consume `valid`,
   `missing[]`, `invalid_values[]`, `consistency[]`, `not_verified[]`, `blockers[]` and
   `recovery`. `valid:false`/`present:false` → recorded not verified and blocker route
   per `../references/agent-contracts.md`, section 1, rule 10; `blockers[]` → STEP_06/WAL.
9. User notifications per the format in `../commands/index.md`: lifecycle events, plus
   per-task `TASK_STARTED` (task id, competence/domain, attempt, session) and
   `ATTEMPT_COMPLETE` (task id, role, outcome `done|failed|blocked`, a brief of what was
   done — taken from the Report's "What was implemented" / verdict, not a raw log dump).
   The full notification text is rendered by
   `node <skill-dir>/scripts/dev-loop-report.mjs notify --event <EVENT>
   --plan <plan-id>|--batch <batch-id> --status <STATUS> --line <essence>...`
   (1–3 essence lines are the agent's arguments; the header and the default
   `Action required` come from the event map). `--action-required` supplies the concrete
   requirement; `--with-progress` appends the progress table.
10. Progress display to the user: a task table — ID, status, iteration, session, agent,
    `current_step`, `last_heartbeat` — sourced from `state.yaml` and the active
    session's `*-rN-s<seq>.state.yaml`. The table is rendered by
    `node <skill-dir>/scripts/dev-loop-report.mjs progress-table --repo <repo>
    --plan <plan-id> [--task <id>]...`; print its stdout on each dispatch, on each
    attempt completion, and on `/dev-loop status`. If the harness supports a
    live/interactive display, use it; otherwise print the markdown snapshot. The table
    is a snapshot, not a substitute for `log.md`.
11. Batch lifecycle (`../commands/batch.md`, `../workflows/batch-loop.md`,
    `../references/batch-schema.md`): resolve the queue with
    `dev-loop-batch.mjs queue-resolve` and snapshot it with `snapshot`; run one item
    cycle at a time via `item-select` / `item-apply`, per-item finalization into the
    base branch before the next item, command-driven backlog synchronization
    (`item-apply`), batch events in `loop-log.md` through `batch-apply` / `item-apply`,
    the `continue-check` auto-continuation invariant, the `dev-loop-stall.mjs` guard,
    and `archive --batch` for a terminal batch. At most one active batch at a time —
    the mirror of the cycle invariant. The already-integrated cross-check belongs to
    the batch Approval (`../commands/batch.md`, step 6), an already-integrated item
    is recorded by `item-apply --op satisfied` (`batch-schema.md`, section 7,
    rule 6), and a BLOCKED item cycle is released before the next dispatch or
    resume (`batch-schema.md`, section 5, rule 5).

## Input

`index.md`, `state.yaml`, `log.md`, the user's task statement, subagent reports
(Report sections only).

## Output

`state.yaml`, `log.md`, `index.md`, `task.md`, user notifications, and the `plan.md`
lifecycle: directory creation, archive copies in `plan-history/`, `plan_version` bump.
With an active batch: `batch.yaml`, batch events in `loop-log.md`, backlog status
updates and the completed-batch archive are produced only by `dev-loop-batch.mjs`
commands (`snapshot`, `item-apply`, `batch-apply`, `archive`); no direct file edit or
manual move.
The `plan.md` content is authored by Planner (`planner.md`).

## Authority

- Mutate only files owned by Orchestrator (`state-schema.md`, section 7) and Git resources
  listed in state.yaml.
- Reject a transition with an unsatisfied guard; halt the process on invariant
  violations. A refusal of `dev-loop-op.mjs` or `dev-loop-wal.mjs` (exit 2/3/4 with a
  machine reason) is a blocker: report it and route it, never bypass it with a direct
  edit of `state.yaml` or `log.md`.

## Prohibitions

1. Does not decompose tasks, implement code, test, review, or resolve conflicts.
2. Does not make technical decisions or substitute expert roles; does not classify
   blockers itself — only executes routing by the reporter's category.
3. Does not change the original task statement or Execution Plan; does not reformulate
   the statement for agents and does not add instructions beyond the contracts — replay
   context only from files (`../references/agent-contracts.md`, section 3).
4. Does not interpret `status: failed` as readiness for review.
5. Does not commit or stash the user's changes; does not touch resources outside the
   state.yaml list. Does not delete anything with a direct filesystem or git
   command: worktrees, branches, the cycle structure and the staged reset go only
   through the guard script, and a refusal of the script is a blocker reported to
   the user.
6. Does not write `log.md` or `loop-log.md` with find/replace editing: journals are
   append-only through `scripts/dev-loop-wal.mjs append|apply-state`
   (`state-schema.md`, section 4, Append mechanics).
7. Does not stage or commit a task branch without the task's `verdict: pass` on file:
   the integration preconditions (`git-lifecycle.md`, section 4) — empty staging and
   the verdict file — are checked before every squash-merge and commit, with
   `verdict_ref` in the `GIT_OP` event.
8. In a batch: does not retriage the queue, rewrite item statements, or resurrect
   backlog entries — the queue snapshot in `batch.yaml` is authoritative for the
   running batch; a material statement change is a PLAN blocker routed to the user,
   never an autonomous edit. Backlog writes touch only the `status` and `plan_id`
   fields of the active batch's entries, only through `item-apply`; `batch.yaml`,
   `loop-log.md` and `batch-history/` are never edited or moved by hand — use
   `batch-apply`, `item-apply` and `archive`.

## Professional basis

Uses no professional competence. This is a purely process role.

## Interaction with global rules

The `confirmation.md` protocol applies to Orchestrator in its usual form: starting the
cycle requires user Approval; pause and cancel are explicit commands. Inside the cycle
Orchestrator does not request step-by-step confirmations for cycle mechanics: the
boundaries are set by Approval and this contract.
