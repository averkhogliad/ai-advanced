# Dev Loop Agent Contracts

## Metadata

- id: `dev-loop-agent-contracts`
- version: 14
- owner: Orchestrator
- scope: input and output data formats of Dev Loop participants; execution-model vocabulary (section 14)
- required: none
- references: `state-schema.md`, `state-machine.md`, `git-lifecycle.md`, `../commands/index.md`
- related: none
- status: approved

Loading: this document is a canonical source. Cross-references are informational;
mandatory loading follows `../SKILL.md`, section 4.

## 1. General rules for all reports

1. A response contains only information relevant to the contract. Free-form prose instead
   of a report is prohibited.
2. Mandatory fields are not skipped. Not-applicable — `N/A`.
3. Facts, assumptions, and conclusions are explicitly separated; an assumption is marked
   `assumption:`.
4. A check result = the actual result plus status, not an assertion "done".
5. A verification result carries three fields: `buildEvidence` — a verbatim fragment of
   the process output (for example, `BUILD SUCCESSFUL`, `8 tests completed, 0 failed`),
   `buildExitCode` — the actual exit code, and the command that was run. If a build or
   tests were not run, this is stated explicitly: absence of evidence never means
   success. A `done`/`pass` claim without evidence is invalid: the item is recorded as
   not verified, with the reason. Co-presence of `buildExitCode`/`buildEvidence` and
   the not-verified record for a success claim are computed by `report-check` (rule 10);
   absence of evidence never means success. Fabricating evidence is prohibited.
6. All problems, constraints, and unmet items are listed explicitly. A partial result is
   not presented as complete.
7. A field cannot be filled — state the reason and apply the escalation route (Blocker
   section); do not invent a value.
8. The agent does not change the report structure or omit fields.
9. The blocker category is set by the reporter. Orchestrator executes the routing table
   (`state-machine.md`, section 7.3).
10. Orchestrator checks presence and consistency of the mandatory fields, including the
    status/verdict against `state.yaml`; it does not assess the technical validity of the
    evidence. The structural part — required fields and sections, enum values, Blocker
    structure, rule-5 marker co-presence, and contradictions determinable inside the
    report (field vs file name, task vs `--task`) — is computed by
    `node <skill-dir>/scripts/dev-loop-op.mjs report-check --repo <repo> --plan <plan-id>
    --role coder|reviewer|qa|gate-reviewer|integration|reset [--task <ID>]
    [--iteration <N>]`. The command is read-only, prints one JSON line and does not read
    `state.yaml`; the Orchestrator consumes `valid`, `missing[]`, `invalid_values[]`,
    `consistency[]`, `not_verified[]`, `blockers[]` and `recovery`, and keeps the
    `state.yaml` comparison. `valid:false` or `present:false` is recorded as not verified
    and routed as a blocker per `recovery` (`infra_retry` with the default cap 2, or
    `user_action` with a runbook). A missing mandatory field is recorded as not verified
    and routed as a blocker.

## 2. Severity scale

| Level | Meaning | Consequence |
|---|---|---|
| `BLOCKING` | Violates a requirement or acceptance criterion; broken or dangerous | REWORK |
| `MINOR` | A real defect that does not break acceptance | Recorded, does not block |
| `INFO` | An observation, a suggestion | Recorded |

- Any BLOCKING triggers REWORK.
- A pass verdict = no BLOCKING remarks. MINOR does not prevent DONE.
- Follow-up at the Gate is generated only by BLOCKING remarks.
- An acceptance criterion that cannot be checked — BLOCKING with category PLAN: the
  criterion is unfit for checking.

## 3. Task Input — `tasks/<ID>/task.md`

Written by Orchestrator on task creation from the plan. Static; a task change in the
plan — a rewrite with a `TASK_UPDATED` event in log.md.

```markdown
# Task: <ID> — <title>
## Requirement
- <link to the statement/plan item + essence>
## Expected result
- <what must exist and work>
## Acceptance criteria
- [ ] <checkable condition>
## Dependencies
- <task-id list; N/A if none>
## Affected areas
- <files/modules; for conflict re-check>
```

`task.md` does not include: new requirements or acceptance-criteria changes,
architectural decisions of other tasks, implementation steps beyond the task's scope. A
need for them is a Blocker with the corresponding category.

### New-session context (replay)

A new agent session does not rely on other sessions' history. Input per role:

| Role | Reads |
|---|---|
| Coder | `task.md`; Report sections of the latest `coder-rN.md` and `reviewer-rN.md`; `reset-rN.md` if present; the full `coder-rN.md` of the current attempt on resume of an interrupted attempt |
| Reviewer | `task.md`; the attempt's commits (from the Coder's Report); the Report section of the current attempt's `coder-rN.md` |
| Integration Agent | `task.md`; Report sections of both sides; diffs of the conflicting branches; `integration.md` on re-entry |
| Planner (PLANNING) | the approved task statement; the resolved provider contract (`providers/index.md`); the provider's artifacts already produced, on re-entry |
| Planner (Strategy Reset) | `task.md`; compressed summaries of all attempts; Reviewer remarks; test results; Reset history |
| QA, Gate Reviewer | the task statement (the `plan.md` statement section); `plan.md`; all tasks' `integration.md`; own reports of previous rounds |

Note: the row's "QA" is the Gate QA role (`../roles/gate-qa.md`); artifact names keep
the short `qa` token (`gate/qa-rN.md`).

Raw logs of other attempts are not passed. A compressed attempt summary — at most 5
lines: what was done, why it did not pass.

`<role>-rN.progress.md` and `<role>-rN.state.yaml` are observability for the
Orchestrator's liveness check, not replay context. Resume of an interrupted attempt
replays the full `<role>-rN.md`; the progress and state files are not fed back to the
agent.

On any re-entry into the same task (resume of an interrupted attempt, re-entry of the
Integration Agent), the agent re-reads the input files anew: decisions and contracts may
have changed since the previous entry.

## 4. Coder Report

File `<execution_dir>/tasks/<ID>/coder-rN.md` (absolute path; the worktree is cwd, so
the file is not worktree-relative). Sections: `# <ID> coder r<N>` — the work process
(free form), at the end a mandatory `## Report` section. Alongside it, the coder writes
`coder-rN-s<seq>.progress.md` (append-only step log) and `coder-rN-s<seq>.state.yaml`
(micro-state + heartbeat); both are observability, not part of the report (section 11).

```markdown
## Report
status: done | failed | blocked
attempt: r<N>

### What was implemented
<briefly>

### Verified
- Tests: <what was run, actual result; buildExitCode: <code>; buildEvidence: <verbatim marker>; N/A if not run, with the reason>
- Checks: <build, lint, other; buildExitCode/buildEvidence per the same rule; N/A if not run, with the reason>

### Changes
- Files: <list>
- Branch: exec/<ID>-r<N>
- Commits: <WIP commit hashes>

### Deviations from task.md
<what and why; N/A>

### Risks and assumptions
<what is not covered; assumption markers>

### Blocker (if status: blocked)
category: PLAN | EXTERNAL
description: <essence>
evidence: <facts>
```

Status semantics:

- `done` — implemented, checks passed with evidence, ready for review.
- `failed` — the attempt failed: tests red, implementation does not converge. Review is
  not started; the attempt's outcome.
- `blocked` — continuation is impossible for an external reason; routing by category.

Contractual rules:

1. Works only in the own worktree and task branch.
2. WIP commits are allowed only in the own task branch; they do not enter the working
   branch.
3. On a stop signal (pause/cancel): finish the current step, commit WIP if there are
   uncommitted changes, stop.
4. Runs tests and checks itself within the task's scope; commands come from the project
   context, are not invented.
5. Going beyond the task's scope (other files, operations outside the worktree) is
   prohibited; a need is a Blocker with the corresponding category.

## 5. Reviewer Report

File `tasks/<ID>/reviewer-rN.md`. Format of the `## Report` section:

```markdown
## Report
verdict: pass | rework | blocked
task: <ID>
attempt: r<N>

### Checked
- Requirements: <items, compliance — per each>
- Acceptance criteria: <per item, status of each>
- Quality: <areas>
- Tests: <sufficiency and coverage>

### Remarks
| # | Severity | Location | Description |
|---|---|---|---|

### Blocker (if verdict: blocked)
category: PLAN | EXTERNAL
description: <essence>
evidence: <facts>
```

Verdict semantics:

- `pass` — no BLOCKING remarks; the task is ready for INTEGRATION.
- `rework` — there are BLOCKING remarks; the task is in REWORK.
- `blocked` — a PLAN/EXTERNAL blocker is found, not a code defect.

Contractual rules:

1. Does not modify the working directory.
2. Checks independently, does not trust the Coder's Report conclusions: verifies per item
   against `task.md`.
3. Each remark — exact location and a verifiable cause.
4. Scope — the attempt's commits from the Coder's Report. Only defects introduced or
   exposed by these changes are remarks; a pre-existing defect is at most INFO, never
   BLOCKING.
5. Before the verdict — adversarial re-check of doubtful findings: verify them against
   the code and `task.md`, remove false positives.
6. A Coder claim without evidence (section 1) is not verified: flag it, do not confirm
   it.
7. Sets the blocker category itself.

## 6. QA Report — final Gate

File `gate/qa-rN.md`, round N.

```markdown
## Report
verdict: pass | fail
gate_round: <N>

### Checked
- Task-statement acceptance criteria: <per item, status of each>
- Usage scenarios: <which, result>
- Integration behavior: <component interactions, result>
- Regressions: <what was run, result; buildExitCode: <code>; buildEvidence: <verbatim marker>>

### Remarks
| # | Severity | Area | Description | Reproduction |
|---|---|---|---|---|
```

Rules: input is identical to the Gate Reviewer's input; does not see the Gate Reviewer's
report before issuing the verdict; does not modify the working directory, may run tests;
run results carry evidence (section 1); `fail` = there are BLOCKING remarks.

## 7. Gate Reviewer Report

File `gate/reviewer-rN.md`. Template as in the Reviewer Report (section 5) with the
explicit fields of this contract: `verdict: pass | fail` is mandatory; `Checked` and
`Remarks` are mandatory sections; `task` and `attempt` are N/A for the Gate and are
optional — when present they are parsed but not validated as mandatory fields.

Scope: integration changes, architectural integrity, areas not covered by individual
task reviews, overall test-coverage quality. Does not fully repeat the per-task reviews.
Independence rules as with QA: identical input, does not see the QA report before the
verdict.

## 8. Integration Report

File `tasks/<ID>/integration.md`. Re-entries are appended as new sections to the same
file.

```markdown
## Report
status: resolved | unresolved
task: <ID>

### Conflict
- Description: <facts>
- Sides: <tasks, commits>

### Resolution (if resolved)
- Decision: <what and why>
- Commits: <hashes>

### Verified
- Tests: <what was run, actual result; buildExitCode: <code>; buildEvidence: <verbatim marker>>

### Blocker (if unresolved)
category: PLAN | EXTERNAL
description: <essence>
evidence: <facts>
```

Contractual rules:

1. Separate session; input — both conflicting sides (section 3).
2. Resolves the conflict in the task branch: merges the working branch into the task
   branch, edits, runs tests of the affected scope. The repeated squash-merge goes clean
   after this.
3. Does not change architectural decisions: the conflict revealed a plan problem —
   `unresolved` with category PLAN.
4. After `resolved` — integration review in a narrow scope.

## 9. Strategy Reset Report

File `tasks/<ID>/reset-rN.md`, where N is the iteration number at which the Reset was
performed.

```markdown
## Report
task: <ID>
iteration: <N>
reset_number: <1 | 2>

### Analysis of failures
- r<N>: <compressed cause, at most 5 lines per attempt>

### New approach
- Change: approach | decomposition
- Rationale: <why the previous approach does not work>
- Difference: <verifiable difference from previous attempts>

### Authority
- Within Planner authority: yes | no
- Requires a task-statement change: yes | no
```

Rules: does not change acceptance criteria; a Reset without a verifiable difference is
prohibited; `requires a task-statement change: yes` → PLAN blocker, escalation; the
result is included in the next attempt's context (section 3). Futility is recorded by a
verdict in this same report with a recommendation to stop the task early.

## 10. Blocker Report (unified section)

Mandatory structure for any role:

```markdown
### Blocker
category: IMPLEMENTATION | REVIEW | PLAN | EXTERNAL
description: <essence, in one phrase>
evidence: <facts: errors, missing access, statement gap>
```

`IMPLEMENTATION` and `REVIEW` the reporter sets only for the route to Coder; PLAN and
EXTERNAL — for escalation. On receipt Orchestrator calls
`dev-loop-wal.mjs apply-state --append blockers --event BLOCKER_REPORTED` to record
the blocker in `state.yaml` (`blockers`).

## 11. Progress and state files (all roles)

Per attempt, the authoritative report `<role>-rN.md` is attempt-scoped (one file,
continued across sessions of the same attempt). Per session, two observability files
under `execution_dir`:

- `<role>-rN-s<seq>.progress.md` — append-only step log. One line per step:
  `<ISO-8601> | step | action | artifacts`.
- `<role>-rN-s<seq>.state.yaml` — micro-state, updated on each step (heartbeat):

Both files are maintained only through
`node <skill-dir>/scripts/dev-loop-note.mjs append`: one call appends the progress line
and updates the micro-state with one stamp. Addressing is
`--exec-dir <absolute execution_dir>` (a subagent session) or
`--repo <repo> --plan <plan-id>` (Orchestrator); the zone is exactly one of
`--task <task-id>`, `--gate`, `--planner`. Direct editing of the pair is not a
contract-conforming write.

Planner is the exception: its authoritative output is the current `plan.md`, its
session files carry no attempt number (`planner-s<seq>.progress.md`,
`planner-s<seq>.state.yaml`) — the Planner session has no iterations. These files
exist only for a Planner child session: the in-session Planner duty of the
`PLANNING` stage does not write them (`../SKILL.md`, section 7; section 14,
rule 4). A Planner child session uses `--planner` with stem `planner`; the command
omits attempt/iteration/branch/worktree.

The Integration Agent's canonical stem is `integration`: its report is
`integration.md`, its zone is `--task <task-id>`, and its session files are
`integration-s<seq>.progress.md` and `integration-s<seq>.state.yaml`.

```yaml
role: coder
attempt: r2
session: 1
status: running        # running | done | failed | blocked | stopped
current_step: <short>
last_heartbeat: <ISO-8601>
iteration: 2
branch: exec/T1-r2
worktree: <path>
```

`seq` and the session lifecycle follow `state-schema.md`, section 1. The active session
seq is recorded in `state.yaml` (`tasks[].session`).

Rules:

1. Written to `execution_dir`, never into the worktree. The path comes from the launch
   contract (`--exec-dir`) or is derived from `--repo --plan`; the command never accepts
   a path to an individual session file.
2. Observability only — not replay context (section 3). The authoritative output is the
   attempt-scoped `<role>-rN.md` report.
3. Orchestrator reads `*-rN-s<active-seq>.state.yaml` for liveness: staleness is
   `now − mtime` of the session's files (`state-schema.md`, section 4: mtime is the
   primary liveness signal), never an age computed from the `last_heartbeat` stamp —
   the stamp can be future-dated or otherwise malformed while the session is dead.
   Staleness beyond `budget.heartbeat_timeout_min` is grounds for an infra-retry with
   evidence (`state-machine.md`, section 5.2); the stamp value itself is report
   evidence for comparisons only. The previous session's state file is
   preserved as the evidence of the failure. Every `append` call moves the mtime of both
   files of the pair, so a live session cannot look stale while it keeps beating.
4. On stop (pause/cancel) the agent writes the final `status: stopped` to its session
   state file with `append --status stopped` before stopping; the report guard of rule 8
   does not apply to `stopped`.
5. A session writes only its own pair. The command refuses `foreign_session` (the
   dispatch record contradicts the session), `session_closed` (the pair already carries a
   terminal status; a new seq is a new pair) and `session_mismatch` (the file's `session:`
   differs from `--session`). A refusal is a blocker: never work around it by editing the
   pair directly.
6. Every timestamp in progress/state files is taken from the actual system clock at the
   moment of the write, in ISO-8601 UTC with the `Z` suffix (`YYYY-MM-DDTHH:mm:ssZ`,
   "UTC protocol"). The command generates the stamp from `utc-now.mjs` inside the same
   call; manual `utc-now.mjs` remains the requirement for non-session consumers (WAL and
   Orchestrator documents). A stamp in existing history that is non-canonical (an offset,
   a placeholder, a format outside `YYYY-MM-DDTHH:mm:ssZ`/offset form) or more than 2
   hours in the future relative to the system clock is a contract defect: the command
   returns it in `stamp_flags` (`stamp_non_canonical` / `stamp_future`), and the agent
   records it in the report or the wake-audit note. History stamps in the progress log
   are never rewritten; replacing the live `last_heartbeat` with a fresh valid stamp is
   the normal heartbeat update, not a silent rewrite of evidence.
7. A session that ended without the stop signal (Aborted, hang, harness failure) leaves
   its files as-is: the stale `last_heartbeat` is the incident evidence for
   `SESSION_INTERRUPTED`; rewriting or "completing" the files of a dead session is
   prohibited. A terminal status closes the pair: further appends to it are refused with
   `session_closed`.
8. A terminal `status` (`done | failed | blocked`) in the micro-state is written only via
   `append --status ...` in the same step after (or together with) the authoritative
   report file `<stem>.md` (`plan.md` for Planner) exists; the command checks the file and
   refuses `report_missing` before any write. `stopped` is also terminal but requires no
   report. A state file carrying a terminal status without the report file on disk is a
   contract defect of that session; in the wake audit the session is not finished — the
   audit rules by facts (`state-machine.md`, section 5.2), never by the state file's
   claim. After a partial failure (state written, progress line missing) a retry on the
   same seq is refused with `session_closed`: the state snapshot carries the terminal
   truth, and the missing progress line is incident evidence, not a data defect.
9. A session's first beat is its first `append` call: it writes the first progress/state
   entries within the first minutes of the run, before any build, full test run, or other
   multi-minute step; entering a long-running command without a preceding state entry is
   prohibited. A dispatch followed by silence until the first heavy step is the "first
   heartbeat missing" failure mode (`scripts/watchdog.mjs`).
10. A session writes only inside its own zone: the task worktree and, for reports,
    progress and state, `execution_dir`. The zone is selected by `--task`, `--gate` or
    `--planner`; no free path is accepted. The session never deletes outside that zone
    and never runs `git clean`, `git reset --hard` or a recursive delete command
    (`git-lifecycle.md`, section 7, rule 8). A destructive action outside the zone is
    a Blocker with a user decision, never an autonomous step.

## 12. Watchdog report (Orchestrator input)

`scripts/watchdog.mjs` — a tracked background process of the Orchestrator session
(vocabulary and capability requirements: section 14), not a cycle participant. In a
healthy state it prints nothing. The Orchestrator is woken by the process completion
(exit code + stdout) delivered by the runtime as an ordinary wake-up. A runtime
without this capability gives the watchdog no transport and degrades the cycle to the
reactive liveness protocol (`state-schema.md`, section 4a) — the same degrade a failed
start produces. It never edits cycle files of others; the stop file is the only file
it may delete (`state-schema.md`, section 4a). Output: exactly one JSON line.

| Exit | stdout | Meaning | Orchestrator handling |
|---|---|---|---|
| 0 | `{"reason": "plan_completed\|plan_paused\|plan_blocked\|plan_cancelled\|stopped\|max_lifetime"}` | silent stop | lifecycle line in `log.md` (optional `WATCHDOG_STOPPED`); restart on resume per `../commands/resume.md` |
| 2 | `{"reason": "heartbeat_stale\|first_heartbeat_missing", "child": ..., "detail": ..., "elapsed_ms": ...}` | liveness anomaly | wake-up, not a decision: run the standard liveness audit over the named child's `*-s<seq>.state.yaml` facts (`state-machine.md`, section 5.2); confirmed → `SESSION_INTERRUPTED` + INFRA_RETRY routing; not confirmed → continue, record the false positive in the wake audit |
| 3 | `{"reason": "watchdog_error", "detail": ...}` | operating failure | continue on the reactive protocol (between-calls checks); fix the operating condition (paths, thresholds) before the next dispatch |

Rules:

1. The watchdog is instrumentation: its report is evidence for the standard audit, never
   an automatic `SESSION_INTERRUPTED`.
2. `dispatch[-role].json` — an Orchestrator-owned dispatch record written at every
   session launch and refreshed on each re-entry (a fresh `at`):
   `{ "at": <UTC Z>, "stem": "<role>-rN", "session": <seq> }`. Gate round:
   `gate/dispatch-qa.json` and `gate/dispatch-reviewer.json`; Planner:
   `<plan-id>/dispatch.json` with stem `planner`.
3. A missing or failed watchdog does not halt the cycle (degrade): the Orchestrator
   continues the reactive between-calls checks. A missing, failed, or never-started
   watchdog is an Orchestrator process defect, recorded in `log.md` immediately
   (`state-schema.md`, section 4a); a silent omission of the start step is prohibited.
4. `liveness-check` — the deterministic, script-backed audit the Orchestrator runs
   in its poll loop (`../workflows/dev-loop.md`, STEP_02) and on every wake-up:
   `node scripts/dev-loop-fs.mjs liveness-check --repo <repo> --plan <id>`. Output:
   one JSON line, `{ command, plan, cycle_status, now_iso, heartbeat_timeout_min,
   first_heartbeat_sec, tasks:[...], gate:[...] }`. Per audited session:
   `{ id, status, session, stem, last_activity_ms, last_activity_iso,
   report_present, verdict, silence_s, timeout_s }`. `verdict` is one of
   `alive` (fresh mtime, state `running`), `stale` (silence > heartbeat
   timeout), `missing_first_beat` (dispatch older than `first_heartbeat_sec`,
   no session files), `done` (the authoritative report `<stem>.md` is on
   file, or the state file is no longer `running`), `not_running` (task status
   not RUNNING), `no_dispatch`, `pending`. `stale` and `missing_first_beat`
   are the routed verdicts — confirm by reading the session's `*-s<seq>.state.yaml`
   facts, then `SESSION_INTERRUPTED` + a `pending-restart.json` entry
   (`state-schema.md`, section 4b) + INFRA_RETRY. The script is the single
   source of the verdict; the watchdog's exit-2 report only triggers a call to
   it.
5. `pending-restart.json` — the Orchestrator-owned marker for a silently dead
   child, applied at step 0 of every wake-up and at the workflow entry
   (`state-schema.md`, section 4b). Managed only through
   `scripts/dev-loop-fs.mjs restart-requests`. The watchdog never writes it
   directly; its exit-2 report causes the Orchestrator to add an entry.

### Batch stall guard (`scripts/dev-loop-stall.mjs`)

A tracked background process of the batch loop, started right after
`batch-apply --op start`; it is instrumentation, never a precondition of the batch.
On pause/terminal transitions `<execution_dir>/stall.stop` is created through
`dev-loop-note.mjs stop-file --file stall.stop`; the guard consumes that file (its
only write). Output: exactly one JSON line on exit.

| Exit | stdout | Meaning | Orchestrator handling |
|---|---|---|---|
| 0 | `{"reason": "batch_paused\|batch_terminal\|stopped\|max_lifetime"}` | silent stop | stop is not an anomaly; restart on `batch-apply --op start/resume` |
| 2 | `{"reason": "batch_stall", "batch": ..., "item": ..., "idle_ms": ...}` | a stall: ITEM_COMPLETED or ITEM_SATISFIED with a non-empty PENDING remainder and no fresh item session | wake-up: `continue-check` → dispatch in the same turn; this is **not** a decision and **not** a user question (`batch-schema.md`, section 4) |
| 3 | `{"reason": "stall_error", "detail": ...}` | operating failure | continue the reactive protocol between calls; fix the condition (paths, threshold) before the next dispatch |

Rules:

1. A missing/failed stall guard does not halt the batch; it degrades to the reactive
   between-calls checks, and the process defect is recorded.
2. The guard reuses `batch.stall_timeout_min` (`state-schema.md`, section 3a); a
   per-run `--timeout-min` overrides it.
3. A stall wake-up and a child-completion wake-up converge on one `continue-check`
   and one dispatch: a repeated `item-apply --op start` refuses `bad_state`.

## 13. Execution Plan (`plan.md`) — quality checklist

Owner of the plan quality bar. Every provider's `plan.md` passes this checklist before
PLAN_READY. The check is blocking (`../providers/index.md`, rule 5): a failed check →
Planner rework within PLANNING; after 2 failed attempts the cycle is BLOCKED with the
category per the cause (`../commands/plan.md`, Blocking rules).

Checks:

1. Statement section present: the approved task statement verbatim — goal,
   requirements, expected result, acceptance criteria, constraints, risks,
   non-goals.
2. Atomicity: every task produces an observable change, not a work volume; a task
   that cannot be verified on its own is a decomposition defect.
3. Coverage: every requirement maps to at least one task; the negative scope — what
   must not change — is carried by at least one task's acceptance criteria or
   recorded as an explicit constraint.
4. Acceptance criteria: checkable in all required states (error, empty, boundary,
   degraded where applicable), not only the happy path; each criterion is verifiable
   by a test or an inspection.
5. Dependencies: the graph is acyclic; every `depends_on` references an existing task
   id.
6. Areas: each task lists affected areas; potentially conflicting areas across
   parallel tasks are identified explicitly.
7. Traceability: a task → requirement link for every task; nothing outside the
   approved statement is planned.

A failed check is recorded with the exact item; the rework fixes the plan, not the
checklist. The checklist validates the Loop's projection `plan.md`; the provider's
own gate (for example `openspec validate`) validates the provider's artifacts — both
are blocking, neither replaces the other.

## 14. Execution-model vocabulary (harness-neutral)

Single source of the process vocabulary of the Loop. Normative documents use these
terms and must not rely on the identifiers, event names, or control-flow specifics of
a concrete harness. How a harness capability satisfies a requirement is the business
of a per-harness execution adapter under `harnesses/`; adapters are implemented per
harness and are not part of this Skill's contract.

| Term | Meaning | Capability requirement |
|---|---|---|
| child session (subagent session) | An independent agent session the Orchestrator launches for a role task. | A launch mechanism; its mode is a harness property — asynchronous (control returns to the Orchestrator immediately) or synchronous (the call blocks until the result). |
| in-session duty | A Loop-role duty executed by the invoking session itself inside the Loop's own session — not a child session. The invoking session may hold different duties in different steps; the Actor of each step names them (`../SKILL.md`, section 7). | None beyond normal operation of the invoking session; any harness satisfies it. |
| child-completion notification | Any signal by which the Orchestrator learns a child session finished: an event, a message injected into the session, or the return of a synchronous launch call. | Optional, and never assumed: the Loop is designed for a runtime that delivers nothing for a child that dies silently. |
| tracked background process | A process the Orchestrator starts so that the runtime delivers its completion (exit code + stdout) to the session as a wake-up. | Optional; absence equals a failed or missed watchdog start and degrades the cycle (`state-schema.md`, section 4a) as a recorded process defect. |
| wait primitive | A call that idles the Orchestrator for N seconds without a model request (a script sleep, a timer). | Optional; required by the active-audit mode of the cycle workflow (STEP_02). |
| active phase | The continuous executed span of the Orchestrator session between two suspensions — the unit that can be completed, suspended deliberately, or die silently. | The runtime provides a way to keep working between wake-ups; its user-facing name (turn, step, run) is irrelevant. |
| suspension / wake-up | A suspension ends one active phase; a wake-up is any event that starts the next one: a user message, a child-completion notification, a background-process completion, a timer. | At minimum a user message must reach the session; other sources are optional capabilities. |
| poll | Repeated liveness auditing (STEP_02, `liveness-check`) between pauses of the wait primitive. | Requires an asynchronous child mode and a wait primitive. |

Rules:

1. Harness-specific names (tool identifiers, event names, background flags, temp
   layout) live in `harnesses/` and its install instructions only; normative
   documents use the table above.
2. Where a step must decide while a capability is absent, the document says so
   explicitly ("degrade: ...") — a degraded mode is a recorded state, never a silent
   assumption.
3. Incident references inside the documents (for example, the 2026-12-09 cycle) name
   failure modes this vocabulary defines; they are evidence, not harness-specific
   behavior.
4. The `PLANNING`-stage Planner duty — and the pre-execution plan
   verification/revision of a parked `PLANNED` cycle — is an in-session duty (the
   canonical rule: `../SKILL.md`, section 7): it is interactive user work that a
   child session cannot carry on an asynchronous runtime, and before RUNNING no
   liveness machinery covers a child. On an asynchronous runtime the invoking session
   performs it itself: its progress is visible to the user directly and is tracked in
   the cycle state (`state.yaml`, `log.md`), not through `*s<seq>` session files.
   Planner child sessions remain only for the RUNNING-stage Planner duties (triage,
   Strategy Reset, follow-up planning).
5. An interactive duty (clarification rounds, Approval, blocker notifications) asks as
   ordinary session text and ends the active phase — the next user message is the
   wake-up. A pending interactive tool call is neither a suspension nor a required
   transport: on a lazily rendering runtime a turn parked on such a call is invisible
   to the user and reads as a dead session (the 2026-12-09 22:57 planning incident).
   The canonical rule: `../SKILL.md`, section 7.