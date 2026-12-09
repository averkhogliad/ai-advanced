# Dev Loop State Schema and Persistence

## Metadata

- id: `dev-loop-state-schema`
- version: 18
- owner: Orchestrator
- scope: storage layout, state.yaml schema, log.md format, write and recovery protocol
- required: none
- references: `state-machine.md`, `git-lifecycle.md`, `agent-contracts.md`, `../commands/index.md`
- related: none
- status: approved

Loading: this document is a canonical source. Cross-references are informational;
mandatory loading follows `../SKILL.md`, section 4.

## 1. Storage layout

```text
.execution/
  index.md                     # registry of cycles
  loop-log.md                  # append-only, loop-lifecycle events across all cycles
  batch.yaml                   # active batch: queue snapshot and item statuses (batch-schema.md)
  batch-history/
    <batch-id>.yaml            # archived completed batches (read-only)
  <plan-id>/
    plan.md                    # current version of the Execution Plan
    plan-history/
      v1.md                    # previous plan versions
    state.yaml                 # current state, not history
    log.md                     # append-only event journal (WAL) of this cycle
    dispatch.json              # Orchestrator: Planner session dispatch record (stem "planner")
    pending-restart.json       # Orchestrator: tasks whose session died silently and need an INFRA_RETRY on the next wake-up (section 4b)
    command-launch.marker      # Orchestrator: the command currently in flight, so an active phase that dies silently is re-run on the next message (section 4c)
    watchdog.stop              # Orchestrator: stop marker; consumed (deleted) by the watchdog on read
    tasks/
      <task-id>/
        task.md                # subtask statement: requirement, dependencies, acceptance criteria. Static
        dispatch.json          # Orchestrator: dispatch record of the launched session (refreshed on re-entry)
        coder-r1.md            # coder attempt 1; mandatory Report section (authoritative, attempt-scoped)
        coder-r1-s1.progress.md   # coder attempt 1, session 1; append-only step log (observability)
        coder-r1-s1.state.yaml    # coder attempt 1, session 1; micro-state + heartbeat (liveness)
        coder-r1-s2.progress.md   # coder attempt 1, session 2 (infra-retry or resume)
        coder-r1-s2.state.yaml
        coder-r2.md
        coder-r2-s1.progress.md
        coder-r2-s1.state.yaml
        reviewer-r1.md         # review of attempt 1; Report section (attempt-scoped)
        reviewer-r1-s1.progress.md
        reviewer-r1-s1.state.yaml
        integration.md         # history of integration operations (Integration Agent, staged-merge)
        reset-r5.md            # Strategy Reset report, if any
    gate/
      qa-r1.md                 # final QA, round 1 (attempt-scoped)
      qa-r1-s1.progress.md
      qa-r1-s1.state.yaml
      dispatch-qa.json         # Orchestrator: Gate QA dispatch record (stem "qa-rN", session)
      reviewer-r1.md           # final Gate Reviewer, round 1
      reviewer-r1-s1.progress.md
      reviewer-r1-s1.state.yaml
```

Rules:

- `.execution/` — runtime state. If the project uses version control, the user is
  responsible for excluding it; the Loop does not inspect ignore rules.
- The git worktree holds code only. Reports, progress logs, and state files live in
  `.execution/`, never in the worktree. Worktree deletion (DONE) and reset (REWORK)
  do not touch them.
- The cycle root (`<base>/<plan-id>`, outside the repository) carries the marker
  `.dev-loop-root.json` and the registry `.dev-loop-registry.json`. Both are written
  only by `scripts/dev-loop-fs.mjs` (`git-lifecycle.md`, section 2a) and are never
  edited by an agent.
- Per attempt, the authoritative report `<role>-rN.md` is attempt-scoped (one file,
  continued across sessions of the same attempt). Per session, two observability files:
  `<role>-rN-s<seq>.progress.md` (append-only step log) and
  `<role>-rN-s<seq>.state.yaml` (micro-state + heartbeat). Applies to every role that
  runs a session: Coder, Reviewer, Gate QA, Gate Reviewer, Integration Agent.
  Planner is the exception: no iterations, no attempt number — its session files are
  `planner-s<seq>.progress.md` and `planner-s<seq>.state.yaml`; its authoritative
  output is `plan.md` (section 2).
- `seq` is a monotonic per-attempt session counter, 1-based. A new session (seq + 1) is
  opened on: initial launch of the attempt, infra-retry (`RUNNING→RUNNING`), resume
  after PAUSED, resume of an interrupted attempt. A new session writes its own progress
  and state files; it does not edit or overwrite another session's files. The active
  session seq for the current attempt is recorded in `state.yaml` (`tasks[].session`).
- Subagent sessions run with the worktree as cwd. They write to `.execution/` via the
  absolute path passed by Orchestrator at launch (the `execution_dir` field). Writing
  there is the only operation permitted outside the worktree.
- `<role>-rN-s<seq>.progress.md` and `<role>-rN-s<seq>.state.yaml` are observability,
  not replay context. Resume of an interrupted attempt replays the full `<role>-rN.md`
  only (`agent-contracts.md`, section 3).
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
status: RUNNING            # READY|PLANNING|PLANNED|RUNNING|GATE|PAUSED|BLOCKED|COMPLETED|CANCELLED
                           # INIT exists only inside the start command and is not persisted
paused_from: null          # RUNNING|GATE|null — status before pause; applies only to PAUSED
plan_version: 1
planning_provider: builtin # resolved from dev-loop/config.yaml at cycle creation; immutable in the cycle
planning_ref: null         # provider's planning-artifact id (e.g. the openspec change id); null for builtin;
                           # fixed during PLANNING, immutable in the cycle (providers/<id>.md)
plan_base: null            # base commit the plan was validated against; fixed at PLAN_READY (commands/plan.md
                           # step 10 / commands/exec.md step 9), after the planning-artifacts commit
                           # (git-lifecycle.md, section 7a); guard at the exec continuation branch
precondition_cycles: []    # plan-ids that must be COMPLETED before this cycle may run (commands/exec.md,
                           # continuation branch); parked, never blocks planning
integration:
  strategy: squash           # squash|merge-no-ff|pr|noop; resolved at cycle creation; immutable in the cycle
  remote: null               # pr only; otherwise null
git_templates:               # resolved from dev-loop/config.yaml at cycle creation; immutable in the cycle
  task_branch: exec/<task-id>-r<N>
  integration_subject: "[<task-id>] <title>"
  finalization_subject: "[<plan-id>] Final integration of execution cycle"
working_branch: exec/<plan-id>
base_branch: <branch at start>
worktrees_root: <absolute path outside the repository>
execution_dir: <absolute path to this cycle's .execution/<plan-id> directory>
last_applied_event_id: 42
updated: <ISO-8601>

budget:
  max_parallel: 3
  max_iterations_per_task: 15
  max_gate_rounds: 3
  gate_rounds_used: 0
  heartbeat_timeout_min: 7

tasks:
  - id: T1
    title: <short title>
    status: REVIEW          # PENDING|READY|RUNNING|REVIEW|REWORK|INTEGRATION|INTEGRATED|DONE|BLOCKED
    iteration: 2
    session: 1              # active session seq for the current attempt
    infra_retries: 0
    branch: exec/T1-r2
    worktree: <worktree path under worktrees_root>
    depends_on: [T3]
    areas: [src/auth]       # affected areas — for conflict re-check
    resets: []             # iterations at which a Strategy Reset was performed
    agent: <competence>/<domain>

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
- `updated` — from the system clock at write time (timestamp rule, section 4).
- `worktrees_root` — the cycle root `<base>/<plan-id>`, where `base` is
  `git.worktrees_root` or the temp default (section 3a). It is resolved, validated and
  created by `root-resolve` at the readiness check (`git-lifecycle.md`, section 2a)
  and fixed in `state.yaml` from the output of that command. Changing the project's
  .gitignore is not required.
- `execution_dir` — absolute path to `<repo-root>/.execution/<plan-id>`. Passed to
  subagents at launch so they can write reports, progress, and state from inside a
  worktree whose cwd is elsewhere. Excluding it from version control is the user's
  responsibility; the Loop does not check. The directory is created and removed only
  by `cycle-create` and `cycle-remove` (`git-lifecycle.md`, section 2a).
- `blockers` — only active blockers. Resolved blockers are removed from the list;
  history remains in log.md.
- DONE tasks remain in `tasks` until the end of the cycle (needed for dependency
  checks).
- `planning_ref` — the binding between the cycle and the provider's planning artifact:
  the id of the created change (provider Flow), the item's change id (batch queue
  snapshot), or the statement-referenced change id. Absent in older cycle files —
  read as `null` (recovery, section 6); a `null` binding for a provider that creates
  artifacts is an integrity defect (state-machine.md, section 8, invariant 8).
- `plan_base` — the base commit at PLAN_READY, fixed after the planning-artifacts
  commit (`git-lifecycle.md`, section 7a). The exec continuation branch compares it
  with the current base-branch HEAD; a moved base is not a defect — the shift is
  classified and resolved by the continuation branch of `commands/exec.md`: a meta
  shift is re-fixed without verification, a substantive shift triggers a blocking
  plan verification with a re-fix on pass. Resolution — the `PLAN_BASE_SHIFT` event.
- `precondition_cycles` — recorded from the statement at the Readiness Check
  (`../roles/planner.md`, Readiness stage). Missing plan-ids (never planned, CANCELLED)
  are a readiness gap; existing but unexecuted PLANNED plan-ids block only the exec
  continuation, never the planning.

## 3a. Project configuration — `dev-loop/config.yaml`

Location: `<repo-root>/dev-loop/config.yaml`. Git content: versioned, reviewed,
migrated like any project file. The file is absent, or a key is absent → the default
of that key recorded in `config.defaults.yaml` (this directory).

Ownership: the `dev-loop` Skill owns the file's meaning; this section owns the
format, location, and precedence. Default values of the keys are owned by
`config.defaults.yaml` — the single record; prose elsewhere states values
informationally and defers to it. The planning provider registry and contracts are
owned by `providers/index.md`; its resolution rules are canonical there (rule 3).

```yaml
planning:
  provider: builtin        # builtin | openspec; registry: providers/index.md
integration:
  strategy: squash         # squash | merge-no-ff | pr | noop; default squash
  remote: origin           # pr only; the remote for the working-branch push
batch:
  on_item_failure: continue   # continue | stop; default continue (batch-schema.md, section 5)
git:
  branches:
    working: "exec/{{plan-id}}"
    task: "exec/{{task-id}}-r{{iteration}}"
  worktrees_root: null      # null → temp default; or an absolute path outside the repository
  commit:
    integration_subject: "[{{task-id}}] {{title}}"
    finalization_subject: "[{{plan-id}}] Final integration of execution cycle"
providers:                 # optional; only settings absent from the provider's own tooling
  openspec:
    version: ~2.0          # openspec CLI pin
    schema: agentic        # workflow schema for openspec changes; default `spec-driven`
                           # (providers/openspec.md: existence and design/tasks checks)
```

Template rules: placeholders — `{{plan-id}}`, `{{task-id}}`, `{{iteration}}`,
`{{title}}`. Validation at cycle creation (`git-lifecycle.md`, section 1): the
working template contains `{{plan-id}}`; the task template contains `{{task-id}}`
and `{{iteration}}`; the resolved names pass git ref-format. An unknown placeholder or
a failed validation is a rejection of the cycle creation, not a fallback. Commit
templates govern the subject only; the commit body stays normative
(`git-lifecycle.md`, sections 4 and 8).

Worktrees base (`git.worktrees_root`): `null` (default) — the platform temp location
`<temp>/dev-loop` (Windows — `%TEMP%\dev-loop`, POSIX — `/tmp/dev-loop`; a per-harness
execution adapter may pin a concrete base by setting `git.worktrees_root`,
`agent-contracts.md`, section 14). A non-null value — an absolute path used as the
base. In
both cases the cycle root is `<base>/<plan-id>`: it is resolved, validated and created
by `root-resolve` (`git-lifecycle.md`, section 2a), lies outside the user's
repository, is marked by the script, and is fixed in `state.yaml` as
`worktrees_root`, immutable within the cycle. The project's `.gitignore` is not
changed. The base and the cycle root are never deleted by the Loop. Temp cleanup
services are a known risk for the default (`git-lifecycle.md`, section 2): for
long-lived cycles a persistent configured base is recommended.

Precedence: defaults of `config.defaults.yaml` → `dev-loop/config.yaml` → per-cycle
`state.yaml`. At cycle creation the resolved `planning_provider` is fixed in
`state.yaml` and is immutable within the cycle: a config change applies to new
cycles only.

Boundaries: `dev-loop/` holds configuration only; runtime state lives in
`.execution/`. The settings of a provider's own tooling (for example
`openspec/config.yaml`) are owned by that tooling and are not duplicated here.
A `providers.openspec.schema` value names the workflow schema passed to the CLI
per `../providers/openspec.md`; the Loop never edits openspec's own files.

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
15 | 2026-11-01T12:45Z | T1 | INFRA_RETRY | attempt=2 | session=1 | reason: heartbeat stale 9m (>7m)
16 | 2026-11-01T12:46Z | T1 | SESSION_INTERRUPTED | session=1 | ended: aborted by user | elapsed=9h31m | heartbeat stale 9h27m | worktree: clean
17 | 2026-11-01T13:00Z | loop | APPROVAL | by user
```

Mandatory events: READINESS_PASSED, APPROVAL, APPROVAL_DENIED, PAUSE_REQUEST,
CANCEL_REQUEST, FORCED_STOP, SESSION_INTERRUPTED, PLAN_UPDATED, TASK_UPDATED,
TRANSITION, PLAN_BASE_SHIFT, WORKTREE_RECREATED, INFRA_RETRY, BLOCKER_REPORTED,
UNBLOCK, GATE_ROUND, GATE_RESULT, PAUSED, RESUMED, CANCELLED, GIT_OP, RECOVERY,
ROLLBACK, RECOVERY_FAILED.

`PLAN_BASE_SHIFT` — a base-branch shift at the exec continuation branch
(`../commands/exec.md`, continuation branch), resolved in the same command run:
cause `meta-shift` (the range `plan_base..HEAD` touches only meta paths:
`plan_base` is re-fixed without verification) or `verification-pass` (the blocking
plan verification passed: `plan_base` is re-fixed to the current HEAD). Detail:
old and new `plan_base`, the commit range. Subject — `loop`.

`WORKTREE_RECREATED` — a missing worktree directory of an active task was recreated
at the fixed path (`git-lifecycle.md`, section 2, rule 7). Detail: task id, reason,
state of the task branch (HEAD, clean/dirty); uncommitted changes are not recoverable
and the event states this. Subject — task-id.

Optional event: `WATCHDOG_STOPPED` — the watchdog process stopped
(`agent-contracts.md`, section 12): reason from its JSON report (silent stop
conditions, max lifetime). Watchdog lifecycle is not a cycle state event; an exit-2
report is processed as a wake-up through the standard audit events
(`SESSION_INTERRUPTED`, `INFRA_RETRY`), not as a `WATCHDOG_*` event.

`SESSION_INTERRUPTED` — an active agent session ended without a Report and without the
stop protocol (Aborted, external cancel, harness failure). Detail: session seq, how it
ended, elapsed time — computed from file mtimes (the session's earliest activity) or the
dispatch record `at`, never from the child's stamp values: a future-dated stamp
distorts elapsed, and the detail names which basis was used; staleness of the
session's files by mtime, the `last_heartbeat` stamp is evidence for comparison only
(`agent-contracts.md`, section 11, rule 3), disposition of the session's uncommitted
changes. This event
distinguishes a user/harness cancel from an agent failure and is the evidence base for
the subsequent INFRA_RETRY.

`event_id` — a monotonic integer counter within the cycle: `last_applied_event_id + 1`.
History in log.md is not edited or deleted.

Append mechanics (both `log.md` and `loop-log.md`): the journal grows **only** by
appending a new line with an append-only file operation run by the shell
(`Add-Content` on PowerShell, `>>` / `tee -a` on POSIX) — one line per event, in the
same action as the state mutation. Find/replace editing of a journal file is
prohibited: such tools operate on the whole file and give no integrity guarantee for
the lines already written; the WAL has no "small, repairable" edits. A damaged or
mistaken line is not rewritten in place — a compensating event is written instead
(`RECOVERY` / `TRANSITION` with the correction).

Timestamp protocol: every `<ISO-8601>` timestamp in log.md is taken from the actual
system clock at the moment of writing the entry, in ISO-8601 UTC with the `Z` suffix
(`YYYY-MM-DDTHH:mm:ssZ`). The stamp is generated with exactly one of the prescribed
commands run by the writer in the same step:

| Runtime | Command |
|---|---|
| node — preferred, every runtime where node runs (it already runs the watchdog) | `node <skill-dir>/scripts/utc-now.mjs` — prints one fresh `YYYY-MM-DDTHH:mm:ssZ` line; the writer passes that line unchanged into the entry. The script derives the stamp from the epoch and takes no arguments, so a local-clock offset cannot leak into it |
| PowerShell 5.1/7+ (fallback where node is unavailable) | `[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')` — the `-AsUtc` switch is prohibited: PowerShell 7+ only; `DateTime.Now` is prohibited: it is the local clock |
| POSIX shell (fallback where node is unavailable) | `date -u +%Y-%m-%dT%H:%M:%SZ` |

The former node command `new Date().toISOString()` is superseded: it emits milliseconds
(`...Tmm:ss.000Z`), which does not match the canonical format above and produced
format drift in written stamps.

No timezone offsets (`+03:00`), no placeholder values (`00:00:00Z` written before the
actual moment), no estimating, reconstructing, or copying a time from memory: any of
these is a protocol defect that invalidates the entry as WAL evidence. Same rule applies
to `last_heartbeat` and every timestamp in progress/state files (`agent-contracts.md`,
section 11, rule 6). Liveness monitoring reads file mtimes as the primary signal and
therefore survives malformed stamps; the stamp itself stays mandatory for report
evidence comparisons.

## 4a. Watchdog protocol

The watchdog (`scripts/watchdog.mjs`, node stdlib) is a tracked background process of
the Orchestrator session (vocabulary: `agent-contracts.md`, section 14): while the
cycle is RUNNING or GATE it periodically audits the
liveness of dispatched child sessions and exits with a JSON report
(`agent-contracts.md`, section 12). In a healthy state it prints nothing; an anomaly
wake-up triggers the standard interrupted-session audit, never an automatic decision.

Rules:

1. Start: entering RUNNING (cycle start or resume). `node <skill-dir>/scripts/watchdog.mjs
   --dir <execution_dir> [--first-sec 300] [--timeout-min <budget.heartbeat_timeout_min>]
   [--max-lifetime-sec 21600] [--stop-file <execution_dir>/watchdog.stop]` — defaults:
   first heartbeat 300 s (the 120 s default produced systematic false positives during
   heavy context loading), heartbeat timeout from `state.yaml`
   (`budget.heartbeat_timeout_min`, fallback 7), poll 15 s, max lifetime 6 h. Starting
   the watchdog is a mandatory step of the RUNNING entry: a missed or skipped start —
   including a skipped process step — is an Orchestrator process defect and is recorded
   in `log.md` (detail of the next event) as soon as it is noticed. A genuinely failed
   start (node unavailable) degrades the cycle to the reactive protocol; the watchdog is
   never a prerequisite of the work, but its absence is never silent.
2. The watchdog deletes `watchdog.stop` on read (its own only write). The stop file is a
   signal, not a cycle state change.
3. GATE runs under the same watchdog: gate sessions carry dispatch records
   (`agent-contracts.md`, section 12, rule 2).
4. Dispatch records are written (or refreshed) by Orchestrator at every session launch —
   before or immediately after the launch, in the same WAL step family. A launch without
   a dispatch record is an Orchestrator defect.
5. The watchdog is not a cycle participant: no `tasks[]` entry, no status, no session;
   its lifecycle lives in `log.md` details and, on stop, in the optional
   `WATCHDOG_STOPPED` event.
6. Thresholds are process tuning, not planning: changing them needs no plan version.

Design notes:

- The design is variant A — a passive background ticker; the Orchestrator is woken
  only by a child completion or by an anomaly. It covers the failure mode that
  completion events cannot see: a dispatched child that dies silently. In the run of
  2026-11-26 three children died; detection took 23–31 minutes and came from user
  prompts. A per-tick subagent was rejected — one model request per tick, jitter and
  session noise; vendor automation was rejected — lock-in. The transport was proven
  by a background node timer (`setTimeout`, 45 s) whose completion the runtime
  delivered with stdout.
- mtime is the primary liveness signal: a malformed `last_heartbeat` cannot hide a
  hang. The 300 s first-heartbeat window replaces the original 120 s, which produced
  false positives during heavy context loading. A false positive costs one
  infra-retry; the iteration counter is not spent (cap 2 per attempt).
- Parent liveness is not read from `ppid` (unreliable on Windows); an orphaned ticker
  is bounded by `--max-lifetime-sec` (6 h).
- A missing, failed or never-started watchdog degrades the cycle to the reactive
  between-calls checks and is recorded as a process defect; node absent is a
  degradation, not a cycle failure. A runtime without the tracked-background-process
  capability (no completion delivery) equals a failed start — the same degrade
  (`agent-contracts.md`, section 14).
- Regression: `scripts/watchdog.smoke.mjs` runs 9 fixtures under the OS temp dir:
  healthy silence, stale heartbeat, missing first heartbeat, a superseded session, a
  dispatch seq with only older files, stop file, paused and completed cycles, and an
  unreadable directory. It asserts the exit code and the JSON line.

## 4b. Restart requests (`pending-restart.json`)

A task whose dispatched session died silently (no Report, no completion
notification) is recorded here so the Orchestrator applies an INFRA_RETRY on the
next wake-up — even if that wake-up is a user message hours later, and even if
the Orchestrator session itself died and resumed in between. The marker is a
file, so it survives parent-session death.

Location: `.execution/<plan-id>/pending-restart.json`. Owner: Orchestrator
(written by the Orchestrator; the watchdog may request an add by writing a line
to its own report — the Orchestrator performs the add through
`scripts/dev-loop-fs.mjs restart-requests --op add`). Format:

```json
{
  "schema": 1,
  "plan_id": "<plan-id>",
  "requests": [
    { "task": "t1", "reason": "heartbeat stale 9m (>7m)", "since": "2026-12-09T08:16:00Z", "attempt": 1, "session": 1 }
  ]
}
```

Mechanics — `node scripts/dev-loop-fs.mjs restart-requests --repo <repo> --plan <id> --op list|add|clear [--task <id>] [--reason <text>] [--attempt <n>] [--session <n>]`:

- `list` — returns the current requests; `[]` when the file is absent.
- `add` — one entry per task: a re-add replaces the previous request for that
  task. `--task` and `--reason` are mandatory; `--attempt`/`--session` are
  informational.
- `clear` — removes the entry for `--task` (no-op if absent).

Protocol:

1. On a confirmed `SESSION_INTERRUPTED` (liveness audit, watchdog exit-2, or
   `liveness-check` verdict `stale`/`missing_first_beat`), the Orchestrator
   records a request: `restart-requests --op add --task <id> --reason <facts>`.
2. Step 0 of every wake-up (any user message, any child-completion notification, any
   background-process completion or watchdog report, any
   timer, and the RUNNING entry of the workflow): `restart-requests
   --op list`; for every entry, apply the INFRA_RETRY routing
   (`state-machine.md`, section 5.2) — dispatch a fresh session for that
   attempt — then `--op clear --task <id>`. The retry runs BEFORE any other
   answer to the user.
3. The cap (`infra_retries < 2`) is checked in `state.yaml`; a cap-exhausted
   task is routed to BLOCKED, category EXTERNAL, and the request is cleared.

## 4c. Command launch marker (`command-launch.marker`)

An active phase that dies mid-command (provider stream abort, process death;
vocabulary: `agent-contracts.md`, section 14) leaves no outcome and no error —
a re-send of the command by the user must not read as a new invocation. The marker
makes the death observable and the recovery automatic, using only the marker's own
presence and the Orchestrator's in-flight knowledge, not harness-level phase records.

Location: `.execution/<plan-id>/command-launch.marker`. Owner: Orchestrator.
Format — one JSON object written at the start of a mutation command:

```json
{ "command": "exec", "plan_id": "<plan-id>", "started_at": "2026-12-09T07:59:22Z", "args_digest": "sha256:..." }
```

Protocol:

1. At the start of a mutation command, check the cycle's marker:
   - the marker was written by the current active phase of this same command →
     in flight; leave it;
   - otherwise the phase that wrote it ended without deleting it — and by the
     deletion rules below the only such end is a silent death mid-command:
     recover the marked command (continuation semantics for `exec`, restart for
     `plan`), then overwrite the marker.
2. Write the marker for the command you are about to run.
3. Delete the marker at every end of the command's active phase: the natural end
   (final notification sent) and any deliberate suspension (the STEP_02 poll
   cap; `pending-restart.json` remains the resumption handoff). A death is the
   only kind of end that leaves the marker behind.

A resend of the same command by the user is NOT a new cycle: it is the recovery
path of a dead active phase. `commands/exec.md` step 1 (the lane check) treats the
resend as the continuation branch when a RUNNING cycle exists for the same plan.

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
7. Re-read `state.yaml`, verify `last_applied_event_id` and the changed fields; verify
   the appended line: the last line of `log.md` contains the `event_id` written in
   step 5, in the format of section 4. Discrepancy — stop, recovery per section 6.

The order is mandatory: log first, state second. The log entry contains everything
needed to rebuild state.

Recovery from `PLANNED` is trivial: no task branches or worktrees exist yet; the
integrity check reduces to comparing `state.yaml` with `log.md` and verifying
`plan.md` is present.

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
| `state.yaml`, `log.md`, `index.md`, `loop-log.md`, `batch.yaml`, `batch-history/`, `plan-history/`, `task.md`, `dispatch.json`, `dispatch-*.json`, `pending-restart.json`, `command-launch.marker`, `watchdog.stop` | Orchestrator |
| `plan.md` — content | Planner |
| `plan.md` — lifecycle (creation, archiving, `plan_version`) | Orchestrator |
| `coder-rN.md`, `coder-rN-s*.progress.md`, `coder-rN-s*.state.yaml` | Coder of the current attempt |
| `reviewer-rN.md`, `reviewer-rN-s*.progress.md`, `reviewer-rN-s*.state.yaml` | Reviewer |
| `integration.md`, `integration-s*.progress.md`, `integration-s*.state.yaml` | Integration Agent |
| `reset-rN.md` | Planner |
| `gate/*.md`, `gate/*-s*.progress.md`, `gate/*-s*.state.yaml` | Gate QA / Gate Reviewer of the corresponding round |
| `.dev-loop-root.json`, `.dev-loop-registry.json` (cycle root) | `scripts/dev-loop-fs.mjs` only; never edited by an agent |

- Orchestrator does not edit subagents' files. It reads `*-rN-s*.state.yaml` of the
  active session for liveness checks (heartbeat staleness); it does not write progress
  or state files.
- Subagents do not write to `state.yaml`, `log.md`, or `loop-log.md`. `plan.md` is
  written only by Planner; archiving into `plan-history/` and the `plan_version` bump
  are performed by Orchestrator (section 2).
- An owner violating another's file is a protocol error.

## 8. index.md

A registry of all cycles: `<plan-id> | status | working branch | created | completed`.
Orchestrator updates it on creation, cycle status change, and completion.
Used by commands to resolve the lanes (`state-machine.md`, section 1a): the planning
lane (`PLANNING`), the dev lane (`RUNNING`/`GATE`/`PAUSED` and dev-origin `BLOCKED`),
and parked `PLANNED` cycles.

## 8a. loop-log.md

Project-level append-only journal of loop-lifecycle events across all cycles. Lives at
`.execution/loop-log.md`, owned by Orchestrator. One line per event:

```text
<ISO-8601> | <plan-id> | <EVENT> | <detail>
```

Events (closed list): `LOOP_STARTED`, `PLAN_READY`, `LOOP_PAUSED`, `LOOP_RESUMED`,
`LOOP_BLOCKED`, `LOOP_UNBLOCKED`, `LOOP_COMPLETED`, `LOOP_CANCELLED`, `RECOVERY_FAILED`.

Batch lifecycle events (closed list, `batch-schema.md`, section 8): `BATCH_STARTED`,
`ITEM_STARTED`, `ITEM_COMPLETED`, `ITEM_BLOCKED`, `BATCH_BLOCKED`, `BATCH_PAUSED`,
`BATCH_RESUMED`, `BATCH_COMPLETED`, `BATCH_CANCELLED`. The subject field carries the
batch id; ITEM events carry the item id in the detail.

Purpose: a single chronological view across sequential loops without mixing per-cycle
WAL (`log.md`). Not a recovery source — per-cycle `log.md` remains the WAL. Orchestrator
appends a line on each cycle status change. History is not edited or deleted.

## 9. Checks on read

Every mutation command starts with step 0:

1. Read `index.md`, `state.yaml`, the tail of `log.md`.
2. Perform the consistency check per section 6.
3. Close incomplete mutations before any command action.
4. Run `fs-check` (`scripts/dev-loop-fs.mjs`) on every mutation command and in
   `/dev-loop status`: every path of `state.yaml` lies inside the allowed zones
   (`../SKILL.md`, section 1.1). A violation is a stop and a RECOVERY_FAILED
   notification; it is never repaired by a direct filesystem command.

`/dev-loop status` — read only; checks are performed, no mutations.