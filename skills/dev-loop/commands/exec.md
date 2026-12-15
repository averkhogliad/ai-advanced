# Dev Loop Command: /dev-loop exec

## Metadata

- id: `dev-loop-command-exec`
- version: 11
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
| 0 | Step 0 of `../commands/index.md`: recovery check, then apply `pending-restart.json` (`../references/state-schema.md`, section 4b) before the command body | Orchestrator | — |
| 0a | Command-launch marker: `node <skill-dir>/scripts/dev-loop-wal.mjs marker --repo <repo> --plan <plan-id> --op check`. Present and this `exec` active phase did not write it → the previous `exec` active phase died silently — re-run it as the continuation branch below. If the marker is absent (or after that recovery), write it for this `exec`: `marker --op write --command exec --args <the exact command argument text>` (`../references/state-schema.md`, section 4c) | Orchestrator | — |
| 1 | Registry, per the lanes (`../references/state-machine.md`, section 1a). A cycle in RUNNING/GATE/PAUSED, or dev-origin BLOCKED, holds the dev lane → reject with the **EXEC_REJECTED** notification (see note below; not a silent no-op). A cycle in PLANNING holds the planning lane → reject: the interactive planning session is single. No PLANNED cycles → step 2 (new cycle). PLANNED cycles exist: argument names an existing PLANNED plan-id → its continuation branch (below); no argument and exactly one PLANNED cycle → its continuation branch; no argument and several PLANNED cycles → reject with the list of plan-ids (`/dev-loop exec <plan-id>` to choose). Executing a new statement while PLANNED cycles are parked is allowed. The step keeps the resolve/reject logic and the EXEC_REJECTED notification; the lane invariant itself is duplicated by the `dev_lane_free`/`planning_lane_free` guards of the transition command | Orchestrator | — |
| 2 | Organizational Readiness Check: repository accessible; git correct; working dir and branch determined; no uncommitted changes; `plan-id` assigned (format `^[a-z0-9][a-z0-9-]{0,63}$`) and the cycle root resolved by `root-resolve` (`git-lifecycle.md`, section 2a); `.execution/` writable | Orchestrator | Failure or guard refusal → report with the list of unresolved items; cycle is not created |
| 3 | Substantive Readiness Check with clarification rounds: goal, requirements, result, acceptance criteria, constraints, risks, non-goals — complete and consistent. Cycle dependencies of the statement (`precondition_cycles`) are cross-checked against `.execution/index.md`: a dependency whose cycle is CANCELLED or unresolvable is a material gap to clarify, never a recorded assumption (`../roles/planner.md`, Readiness stage). Material gaps → clarifying questions to the user in rounds (at most 3), answers recorded into the statement draft; gaps remaining after the cap → explicit "as is" decision: the user accepts the statement with the open questions recorded in it, or the cycle is not created (`../roles/planner.md`, Readiness stage) | Planner (in-session duty — `../SKILL.md`, section 7) | Gap closed → step 4; refused or "as is" declined → cycle is not created |
| 4 | Create `.execution/<plan-id>/` by `cycle-create` (state.yaml status READY with `worktrees_root` taken from the `root-resolve` output, log.md, index.md entry), event READINESS_PASSED | Orchestrator | — |
| 5 | Approval request: show the final task statement (goal, result, criteria, risks and mitigations), wait for explicit consent | Orchestrator | Refusal → `cycle-remove`, APPROVAL_DENIED notification. Cycle is not created |
| 6 | Approval received → event APPROVAL, status PLANNING | Orchestrator | — |
| 7 | Execution Plan into `plan.md` by the planning provider resolved from `dev-loop/config.yaml` (registry and contracts: `../providers/index.md`; the resolved provider is fixed in `state.yaml` as `planning_provider`); the provider's planning-artifact id is fixed in `state.yaml` as `planning_ref` (`state-schema.md`, section 3); then the plan quality checklist (`../references/agent-contracts.md`, section 13) — blocking together with the provider's own gate | Planner (in-session duty — `../SKILL.md`, section 7) | Problem requiring the user → step 8; plan ready → step 9 |
| 8 | Status BLOCKED, notification with the reason | Orchestrator | User decision → `/dev-loop resume` |
| 9 | Finalization of planning into RUNNING, in order: 9a `plan-artifacts-commit --plan <plan-id> --artifact <repo-relative-path>...` while HEAD is `base_branch` (versioned provider artifact committed before `plan_base` is fixed; `committed:false` with `no_artifact_ref` is legal, see `git-lifecycle.md` section 7a); 9b `branch-create --plan <plan-id>` — the working branch `exec/<plan-id>` from the base HEAD that includes the artifact commit; 9c fix `plan_base` to that base-branch HEAD (the full 40-hex hash from `git rev-parse`) through `dev-loop-wal.mjs apply-state` (the step's transition/`PLAN_READY` event; a moved base uses `PLAN_BASE_SHIFT`); status RUNNING; PLAN_READY notification (plan, subtasks, dependencies, parallelization, number of coders) | Orchestrator | Then — Workflow `../workflows/dev-loop.md` |

## Continuation branch (step 1: a named or unambiguous cycle in status PLANNED)

1. Guards, in order. Any failure → reject with the reason; the cycle stays PLANNED
   (parked). The guards are evaluated by
   `node <skill-dir>/scripts/dev-loop-op.mjs transition --level loop --to RUNNING`
   (`preconditions_completed`, `plan_base_intact`, `dev_lane_free`); the command writes
   `PLANNED → RUNNING` only when they pass. The plan-base classification is
   read-only: `node <skill-dir>/scripts/dev-loop-fs.mjs plan-base-check --repo <repo>
   --plan <plan-id>` (constant meta roots: `.execution/`, `dev-loop/`, `openspec/`);
   after a meta shift or a passing verification it re-fixes `plan_base` through
   `plan-base-fix` and the transition is re-run.
   - every `precondition_cycles` plan-id is COMPLETED (`state.yaml`,
     `state-schema.md`, section 3);
   - `plan_base` equals the current base-branch HEAD. A moved base is not a defect —
     the shift is classified by `plan-base-check` from the commits in the range
     `plan_base..HEAD` of the base branch:
     - meta shift — every path in the range is under a meta root: `.execution/`,
       `dev-loop/`, and the versioned planning-artifact directories of the providers
       (`openspec/`). Source, build, dependency, and test files are outside the range.
       `plan-base-fix --cause meta-shift` re-fixes `plan_base` to the current HEAD and
       records a `PLAN_BASE_SHIFT` event (`state-schema.md`, section 4; cause
       `meta-shift`; detail: old and new `plan_base`, range); no plan verification
       runs; the branch continues.
     - substantive shift — anything else. Planner verifies the plan against the
       current base (areas, preconditions, task file sets), revision per
       `state-schema.md`, section 2 when material. The verification is blocking: the
       status stays PLANNED until it passes. On pass — `plan-base-fix --cause
       verification-pass [--detail <fact>]` re-fixes `plan_base` to the current HEAD
       with a `PLAN_BASE_SHIFT` event (cause `verification-pass`), so the guard does
       not trigger again for the same base on a re-execution of the cycle.
2. The plan is already approved and present (`plan.md`, PLAN_READY sent); Approval is
   not requested again.
2a. Resolve the cycle root and record it before the transition:
    `node <skill-dir>/scripts/dev-loop-fs.mjs root-resolve --repo <repo> --plan <plan-id>`;
    then
    `node <skill-dir>/scripts/dev-loop-wal.mjs apply-state --repo <repo> --plan <plan-id>
    --event ROOT_RESOLVED --set worktrees_root=<root> --detail <text>`, where `<root>`
    is `root` from the `root-resolve` JSON output and the detail names the root and
    its `base_type`. `worktrees_root` is mandatory from RUNNING on
    (`../references/state-schema.md`, section 3). If `state.yaml` already carries the
    same root, the step is a no-op (a repeated exec after a failed transition must not
    write a second `ROOT_RESOLVED`).
3. Create the working branch `exec/<plan-id>` by `branch-create` (main checkout, from
   the base HEAD); apply `transition --level loop --to RUNNING` (guards re-evaluated);
   status PLANNED → RUNNING; PLAN_READY is not repeated (informational event only).
4. Then — Workflow `../workflows/dev-loop.md`.
5. On a clean command end (final notification sent) and on every deliberate
   suspension exit (the STEP_02 poll cap; `pending-restart.json` remains the
   resumption handoff):
   `node <skill-dir>/scripts/dev-loop-wal.mjs marker --repo <repo> --plan <plan-id> --op delete`
   (`../references/state-schema.md`, section 4c). The delete is idempotent. A marker
   left behind is the signal that the active phase died silently and is re-run on the
   next message (step 0a).

## EXEC_REJECTED notification (step 1, dev-lane busy)

A repeat `/dev-loop exec` while a cycle is RUNNING is correct behavior (the
lane is single) — but it must NOT read as "again no answer". The notification
is mandatory and explicit. The text is rendered by
`node <skill-dir>/scripts/dev-loop-report.mjs exec-rejected --plan <plan-id> [--no-eta]`:
the header and body interpolate the lane-holder status, the progress table is included
always, and the ETA block is included only when at least one RUNNING task has a live
session (`--no-eta` removes it).

```text
LOOP <plan-id> | <status> | EXEC_REJECTED
/dev-loop exec отклонён: dev-lane занят циклом <plan-id> (<status>). Повторный exec
не создаёт второй цикл и ничего не запускает; текущий цикл уже выполняется.
Для отчёта: /dev-loop status. Результаты текущих задач придут автоматически
(следующий автоаудит — см. ETA ниже).
Action required: no
```

This is the user-visible difference between "silence" and "the cycle is
already working".
