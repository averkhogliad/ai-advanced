# Dev Loop Commands

## Metadata

- id: `dev-loop-commands`
- version: 9
- owner: Orchestrator
- scope: command registry, shared command rules, notification formats
- required: `../references/state-schema.md`
- references: `../references/state-machine.md`, `../references/git-lifecycle.md`, `../roles/orchestrator.md`, `../workflows/dev-loop.md`
- related: none
- status: approved

## Command registry

Single source of command identifiers and files. Validate the subcommand against this
table before reading a command file. Invocation contract — `../SKILL.md`, section 2.1;
the bare `dev-loop <task-statement>` form is `exec`.

| Command | File | Scope |
|---|---|---|
| `exec` | `exec.md` | full cycle from the statement, or continuation from `PLANNED` |
| `plan` | `plan.md` | planning only, stops at status `PLANNED` |
| `status` | `status.md` | read-only cycle report |
| `pause` | `pause.md` | stop the cycle, preserve worktrees and changes |
| `resume` | `resume.md` | continue after `PAUSED` or `BLOCKED` |
| `cancel` | `cancel.md` | terminate the cycle; no rollback, no loss of changes |
| `batch` | `batch.md` | outer loop: sequential full cycles over a queue of changes, with per-item integration into the base branch |

## Rules

1. One mutation command at a time. `/dev-loop status` — read, no restrictions.
2. Loading: `../references/state-schema.md` is required for every command. State-machine
   and Git-lifecycle are required only by the mutation commands that use them, per
   `../SKILL.md`, section 4.1. The `references:` entry for `../roles/orchestrator.md` is
   informational; the Loop loading policy loads Orchestrator as the command executor.
   Inline references to state, Git, or report rules do not expand the mandatory
   context.
3. Step 0 of every mutation command: read `.execution/index.md` (the lane registry);
   then `node <skill-dir>/scripts/dev-loop-wal.mjs check --repo <repo> --plan <plan-id>`.
   `verdict: incomplete` — close the mutation with `recover` (automatic; explicit mode
   per `../references/state-schema.md`, section 6, when an event has no `ops=`) and
   repeat `check`; `inconsistent` or `unreadable` — stop and route by section 6
   (RECOVERY_FAILED when unresolvable). The exception is `/dev-loop cancel`: it
   proceeds on `inconsistent` (`cancel.md`); `unreadable` still stops it. Then, before
   any other action, apply
   `pending-restart.json` (`../references/state-schema.md`, section 4b):
   `restart-requests --op list`; for every entry, run the INFRA_RETRY routing
   (`../workflows/dev-loop.md`, STEP_02.4) and `--op clear --task <id>`. Then the
   command's step 0a marker (`../references/state-schema.md`, section 4c). A pending
   restart is handled before the command's own body so a silently dead child is
   retried even when the user's message is unrelated. Refusals and failures of the
   scripts (exit 2/3/4) follow decision D3: they are a blocker (or RECOVERY_FAILED
   when the state itself is unreadable), never worked around by a direct edit.
4. Mutation commands run in the active Orchestrator session; when no active session
   exists (PAUSED, BLOCKED, cycle inactive) the command opens a new one.
5. Every transition is recorded by the WAL protocol
   (`../references/state-schema.md`, section 5).
6. This file owns the registry, shared command rules, and notification formats only.
   The behavior of a command is owned by its file in this directory and is not
   restated here.

## Notification format

The full notification text is rendered by
`node <skill-dir>/scripts/dev-loop-report.mjs notify --event <EVENT>
--plan <plan-id> | --batch <batch-id> --status <STATUS> --line <essence>...
[--action-required <text>] [--with-progress] [--eta]` (read-only; rendered text on
stdout). The first header field is the plan-id; for `BATCH_*` / `ITEM_*` events it is
the batch-id. The agent passes 1–3 essence lines and the facts; it does not compose the
header or the default `Action required` line by hand.

```text
LOOP <plan-id|batch-id> | <status> | <EVENT>
<essence, 1–3 lines>
Action required: <no | what is required from the user>
```

`--action-required` replaces the default with the concrete requirement (for example
`TASK_BLOCKED`: "yes on PLAN/EXTERNAL" → what exactly must be decided).
`--with-progress` appends the progress table (`dev-loop-report.mjs progress-table`);
`--eta` appends the next-auto-audit ETA (thresholds `poll_interval_sec` /
`max_poll_lifetime_min`, `../references/state-schema.md`, section 3a).

## Mandatory notification events

| Event | When | Action required |
|---|---|---|
| APPROVAL_REQUEST | final task statement shown | yes: consent or refusal |
| APPROVAL_DENIED | Approval refused, structure deleted | no |
| PLAN_READY | plan shown: subtasks, dependencies, parallelization | in `/dev-loop plan`: yes — the cycle is parked; `/dev-loop exec <plan-id>` to run or leave parked. In `/dev-loop exec`: no, informational (RUNNING follows) |
| PLAN_BASE_SHIFT | exec continuation: base-branch shift resolved — meta-only drift auto re-fixed, or plan verification passed and `plan_base` re-fixed | no, informational |
| TASK_STARTED | a subagent starts a task: task id, role/specialization, attempt, session | no, informational |
| ATTEMPT_COMPLETE | an attempt finishes: task id, role, outcome (`done\|failed\|blocked`), brief of what was done | no, informational |
| TASK_BLOCKED | task BLOCKED: category, what to decide | yes on PLAN/EXTERNAL |
| LOOP_BLOCKED | no executable tasks, list of blockers | yes |
| GATE_RESULT | Gate QA and Gate Reviewer verdicts, round | yes on remarks |
| COMPLETED | cycle finished: branch, task commits, gate round, base-branch finalization result | for a provider whose contract defines a planning artifact (e.g. openspec): yes — archive decision per the provider (`../providers/openspec.md`): archive the change or keep it |
| PAUSED / RESUMED | state, active tasks | no |
| CANCELLED | preserved/deleted, branches | no |
| RECOVERY_FAILED | check discrepancies, decision | yes |
| BATCH_STARTED | batch opened: queue size, source, strategy, failure policy | no, informational |
| ITEM_STARTED / ITEM_COMPLETED / ITEM_SATISFIED | batch item cycle start / completion, or the item recorded as already integrated in the base: item id, plan id, result | no, informational |
| ITEM_BLOCKED | batch item BLOCKED: cause, what to decide | yes |
| BATCH_BLOCKED | batch halted: systemic failure or stop policy, queue position | yes |
| BATCH_PAUSED / BATCH_RESUMED | batch state, queue position | no |
| BATCH_COMPLETED | batch finished: per-item results (base commit / PR / blocker), totals | no |
| BATCH_CANCELLED | preserved state, items, branches | no |

The table is the data of `scripts/lib/render.mjs` `EVENT_MAP`: the default
`Action required` column is returned by the command verbatim; `--action-required`
overrides it. The list is closed — a new event is one delivery: this table plus
`EVENT_MAP` (and the WAL journal list when the event is written to a journal).

`TASK_STARTED` and `ATTEMPT_COMPLETE` are per-task, informational. They accompany the
progress table (`../roles/orchestrator.md`, responsibility 10) on each dispatch and each
attempt completion. `ATTEMPT_COMPLETE` carries the outcome and a one-line brief from the
Report; it is not a substitute for the review verdict or the Gate.

A material change to requirements, architecture, or scope is always accompanied by
TASK_BLOCKED or LOOP_BLOCKED with category PLAN and Action required. Clarifications
within the original requirements do not require a blocker. Silent scope expansion in
notifications is prohibited.
