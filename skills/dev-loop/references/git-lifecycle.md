# Dev Loop Git Lifecycle

## Metadata

- id: `dev-loop-git-lifecycle`
- version: 10
- owner: Orchestrator
- scope: branching, worktree, WIP commits, integration, pause/cancel, Git-operation safety
- required: none
- references: `state-machine.md`, `state-schema.md`, `agent-contracts.md`
- related: none
- status: approved

Loading: this document is a canonical source. Cross-references are informational;
mandatory loading follows `../SKILL.md`, section 4.

## 1. Branching

| Branch | Purpose | Creation |
|---|---|---|
| `base_branch` | The branch at cycle start; fixed in state.yaml | — |
| `exec/<plan-id>` | The cycle's working branch; all integrations go here | Orchestrator at `PLANNING → RUNNING` from base (also the `PLANNED → RUNNING` continuation) |
| `exec/<task-id>-r<N>` | Task branch of attempt N | Orchestrator at `READY → RUNNING` / `REWORK → RUNNING` from the current HEAD of the working branch |

The working branch is created by `scripts/dev-loop-fs.mjs branch-create` (`--plan`):
only in the main checkout, from the `base_branch` HEAD, and idempotently — a re-run
checks out an existing branch (`created:false`); the returned `git_op` records the
HEAD hash and, when created, the base it came from.

Rules:

- Membership in the cycle is determined by the list in `state.yaml`, not by a name prefix.
- REWORK after integration — a new branch from the current HEAD of the working branch
  (agreed).
- The working branch contains only commits that passed tests and integration review.
- Branch names are resolved from the templates fixed in `state.yaml` at cycle creation
  (`git_templates`, resolved from `dev-loop/config.yaml` — `state-schema.md`,
  section 3a): the working branch from `git.branches.working`, the task branch from
  `git.branches.task`. Placeholders: `{{plan-id}}`, `{{task-id}}`, `{{iteration}}`.
  Defaults reproduce the table above. Validation at cycle creation: the working
  template contains `{{plan-id}}`; the task template contains `{{task-id}}` and
  `{{iteration}}` (adding `{{plan-id}}` to the task template is recommended when
  task branches are preserved across cycles); the resolved names pass git
  ref-format. A failed validation is a rejection of the cycle creation, not a
  fallback.

## 2. Worktree

Every operation of this section is performed by
`node <skill-dir>/scripts/dev-loop-fs.mjs <command>` (section 2a); the agent never
creates or removes a worktree with a direct filesystem or git command.

1. One worktree per active task; created at `READY → RUNNING` by `worktree-add`
   (`--plan`, `--task`, `--iteration`), path `<cycle root>/<task-id>-r<N>`.
2. Cycle root — `<base>/<plan-id>`, where `base` is `git.worktrees_root` or, when
   the key is `null`, the platform temp location `<temp>/dev-loop`
   (`state-schema.md`, section 3a).
   `root-resolve` computes, validates and creates it at the readiness check and
   writes the marker `.dev-loop-root.json`; the resolved path is fixed in
   `state.yaml` as `worktrees_root`. The root lies outside the user's repository;
   the project's .gitignore is not changed.
3. The worktree holds code only. Reports, progress logs, and state files are written to
   `.execution/` (via `execution_dir`), never into the worktree. Reuse (REWORK) and
   deletion (DONE) of a worktree do not affect them.
4. REWORK of the same task — `worktree-add` with the new iteration: the script removes
   the previous worktree of the task (refusing while it holds uncommitted changes)
   and creates a new one for the new task branch.
5. Deletion — after `DONE`: `worktree-remove` (`git worktree remove` without
   `--force`; uncommitted changes stop the removal) and `branch-delete`
   (`git branch -d`). The cycle root is never deleted.
6. User worktrees are not identified by name — the script acts only on worktrees it
   has recorded in its own registry.
7. A missing worktree directory of an active task — an external deletion (a temp
   cleanup service is a known cause for the temp default; `state-schema.md`,
   section 3a). At the next resume or integrity check the Orchestrator runs
   `worktree-recreate`: the script prunes the stale registration, recreates the
   worktree from the task branch and returns the `WORKTREE_RECREATED` event (task,
   reason, state of the task branch); the attempt continues from the task-branch
   HEAD. Uncommitted changes are not recoverable; the event states this.

### 2a. Guard script

`scripts/dev-loop-fs.mjs` owns the filesystem mechanics of the Loop. Commands:
`root-resolve`, `cycle-create`, `cycle-remove` (with `--allow-empty`), `worktree-add`,
`worktree-remove`, `worktree-recreate`, `branch-delete`, `reset-staged`, `fs-check`,
`branch-create`, `integration-check`, `integration-merge`, `integration-commit`,
`plan-artifacts-commit`, `plan-base-check`, `plan-base-fix`, `finalize`. Common
arguments: `--repo <path>`, `--plan <id>`, `--task <id>`, `--iteration <n>`,
`--artifact <path>` (repeatable), `--op`, `--strategy`, `--phase`, `--return-to`,
`--cause`, `--detail`, `--allow-empty`, `--dry-run`. No command accepts a filesystem
path to act upon; stage-6 commands derive every managed path from the repository root
and the state file. `--artifact` is a repository-relative content path, never a target
of a filesystem operation; it is passed to `git add` as a pathspec.

| Exit | Meaning | Handling |
|---|---|---|
| `0` | done; one JSON line with the result and, where applicable, a `git_op` event for `log.md` | append the `git_op` through `node <skill-dir>/scripts/dev-loop-wal.mjs append --repo <repo> --plan <plan-id> --event GIT_OP ...`; use the returned paths |
| `2` | refused by a guard; nothing changed | blocker, category EXTERNAL, with `reason` and `detail` |
| `3` | a started operation stopped (git refused, permissions) | stop and inspect `detail`; nothing is retried with a direct command |

Guards — each is a refusal, before any change:

1. A plan identifier matches `^[a-z0-9][a-z0-9-]{0,63}$`; a task identifier
   matches the state/journal grammar `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` (`T1` is
   legal, `loop` is not). The pre-existing worktree/branch commands retain their
   lowercase task-id grammar.
2. A path is absolute, non-empty and contains no `..`.
3. An existing target resolves to itself (`realpath`).
4. No junction or symlink in the managed path below the base.
5. The target is not a filesystem root, the home directory, the temp base, the
   repository, a parent of the repository, `.git` or a system directory, and is not
   an ancestor of any of them.
6. The cycle root lies outside the repository.
7. The target is a strict descendant of the cycle root, or exactly
   `<repo-root>/.execution/<plan-id>`.
8. An existing cycle root is either empty or marked by the script for the same plan
   and the same real base.
9. `worktree-remove` and `worktree-recreate` act only on a worktree present in the
   script registry, registered in `git worktree list` of this repository, and named
   by `state.yaml`.
10. `branch-delete` acts only on `exec/<task-id>-r<N>` that is not the base, the
    working branch or the current branch, and is not checked out in a worktree.
11. Stage-6 git commands act only on branches named in `state.yaml`
    (`working_branch`, `base_branch`, `tasks[].branch`) and only in the main checkout
    (`git rev-parse --git-common-dir` equals `--git-dir`); a task worktree is refused
    (`not_main_checkout`).
12. Staging/tree cleanliness: staging is empty unless the phase explicitly owns it;
    any worktree record outside `.execution/**` is a refusal (`tree_not_clean`, or
    `dirty_checkout` for `branch-create`). Records under `.execution/**` are the known
    runtime resources: they are tolerated and reported as `known_untracked`. For
    `plan-artifacts-commit` the declared `--artifact` paths are the only additional
    tolerated records. A phase owns only the staged paths of its own diff,
    computed from the merge base (`git diff <base>...<working>` for finalization,
    `git diff <working>...<task-branch>` for `integration-commit`): a path changed
    only on the other side of the divergence is not owned. Any other staged-only
    path is `foreign_staged` before any mutation. Unmerged entries belong to the
    started merge and are not foreign for `finalize --phase abort`/`clear-conflict`.
13. A verdict-file precondition means `tasks/<task-id>/reviewer-r<N>.md` exists and
    contains a line matching `^verdict:\s*pass\s*$`. This is a minimal local grep;
    full presence/consistency validation remains `dev-loop-op.mjs report-check`.
14. Merge-state guards: `integration-merge --op clear-conflict` requires unmerged
    entries in the staging area; `finalize --phase abort` requires `MERGE_HEAD`.
15. Artifact paths in `plan-artifacts-commit` are repository-relative, contain no
    `..`, and lie under the constant planning-artifact roots `dev-loop/` or
    `openspec/`. `.execution/**` is never committed (`execution_path_forbidden`); the
    meta classification roots are the constants `.execution/`, `dev-loop/`,
    `openspec/` — there is no `git.meta_paths` configuration key. Prefix comparison
    follows the filesystem: case-insensitive on Windows, case-sensitive on POSIX.
16. `finalize --strategy` equals `integration.strategy` fixed in `state.yaml`; the
    `pr` strategy requires a non-null `integration.remote`; `push` exists only in
    `finalize --strategy pr`.
17. Branch names pass `git check-ref-format --branch` before use.
18. `cycle-remove --allow-empty` acts only on `<repo>/.execution/<plan-id>` that
    contains no `state.yaml`, no `log.md` and no other entries. A state-bearing
    directory is refused (`dir_has_state`), a journaled one (`dir_not_empty_logged`),
    unexpected files (`unexpected_files`); only a truly empty directory is removed and
    the command appends `CYCLE_REMOVED_EMPTY` through
    `dev-loop-wal.mjs append --journal loop-log --subject <plan-id>`.

A refusal of a stage-6 git command after the cycle context is loaded carries the same
`git_op` payload in its JSON (`{"git_op": {...}}`, detail = machine reason); the agent
appends it to `log.md` through `dev-loop-wal.mjs append --event GIT_OP`. Argument
refusals (`unknown_command`, `unknown_argument`, `bad_id`, `missing_argument`) carry
no payload.

Why: cleanup once removed files outside the project. The boundary is default-deny —
the four zones of `../SKILL.md`, section 1.1, and nothing else. Path resolution,
validation and deletion are deterministic code, not an agent decision.

Records: the script writes the marker `.dev-loop-root.json` and the registry
`.dev-loop-registry.json` in the cycle root (`state-schema.md`, sections 1 and 7).
The marker records `plan_id`, `base_type` and the real base path; the base is
re-resolved on every command and a mismatch is a refusal. The registry is the only
source of "worktrees this Loop created": a worktree named in `state.yaml` but absent
from the registry is a blocker, not a cleanup candidate.

Version limit: only the default task-branch template `exec/<task-id>-r<N>` is
accepted; a configured custom template is a blocker until the script supports it.

Regression: `scripts/dev-loop-fs.smoke.mjs` — a check suite over pure guard functions
and throwaway fixtures under the OS temp dir: root resolution, adoption and refusal of
existing directories, the cycle structure, worktree add/remove/rework/recreate,
branch deletion, staged reset, the boundary check, a junction in the managed path, an
entry point reached through a junction and the argument surface. The suite never acts
on a real project, the real cycle-root base, the home directory or a filesystem root.

Residual risk: instructions and the script cannot stop an agent that writes its own
deletion code (`node -e`, a raw shell command). That last line is the harness: deny
destructive shell patterns and make the script directory read-only; for strong
isolation run the agent under an OS account without access to user data. This layer
is not configured yet.

## 3. WIP policy

1. WIP commits are allowed only in the coder's task branch.
2. They do not mean task completion; they do not replace tests and review.
3. They do not enter the working branch before checks pass.
4. Review scope — the attempt's commits: the range from the branch point to the HEAD of
   the task branch.
5. On stop (pause/cancel) the coder commits WIP; on a forced stop uncommitted changes
   remain in the worktree — preserved, not lost.

## 4. Integration — staged squash-merge

The order is mandatory. The working branch receives only verified commits.

Preconditions — checked by the read-only `integration-check` command before step 1;
not satisfied → no staging, `GIT_OP` event with the reason, routing by blocker
classification. The command refuses a wrong checkout, a non-empty staging area, a
worktree outside `.execution/**`, and a missing/non-pass verdict:

1. Staging is empty and consistent with the cycle state: `git diff --cached` is empty
   and `git status --porcelain=v1` shows nothing outside the cycle's known resources.
   Staging is never "mixed with": a foreign or half-finished staging area is reset or
   escalated before a new task's squash-merge starts.
2. The task's review verdict exists on file and reads `verdict: pass`
   (`tasks/<task-id>/reviewer-rN.md`, Report section). Staging without a pass verdict is
   a process defect. The `GIT_OP` event of the staging — and of the commit — carries
   `verdict_ref: tasks/<task-id>/reviewer-rN.md`: the WAL keeps the permission trace to
   the exact verdict.

1. `integration-merge --op merge` runs `git merge --squash <task-branch>` in the
   working branch: changes are staged, no commit.
2. Conflict: the command exits 3 with `conflicts[]` in the JSON and a conflict-fact
   `GIT_OP`; the task stays in `INTEGRATION`, launch Integration Agent (contract —
   `agent-contracts.md`, section 8). The command never resolves a conflict and never
   touches the staging area. After `resolved` — `integration-merge --op clear-conflict`
   (guarded return of the staged set to HEAD), then repeat the squash-merge; it goes
   clean.
3. Tests of the affected scope on the staged state.
4. Red tests: staged reset by `reset-staged` (section 2a: only the staged paths
   return to HEAD; unstaged changes stop the reset), task `INTEGRATION → REWORK` after
   Planner triage. The working branch is not affected.
5. Green tests: task `INTEGRATION → INTEGRATED` (changes staged, awaiting review).
6. Integration review in a narrow scope: staged diff (`git diff --cached`) and Report
   sections of tasks whose areas overlap. A full re-pass of the task's code is not
   performed.
7. Review pass: `integration-commit` creates the commit in the working branch —
   subject from the `integration_subject` template fixed in `state.yaml` (default
   `[<task-id>] <title>`), body normative with `task`, `attempt`, `plan`, `verdict`
   lines. The `GIT_OP` event carries the same `verdict_ref` as the staging.
   Task `INTEGRATED → DONE`; the `GIT_OP` event id is the canonical commit evidence.
8. Review fail: staged reset by `reset-staged`, task `INTEGRATED → REWORK` by the
   route in `state-machine.md`. No commit was made, the working branch is clean.
9. `DONE`: `worktree-remove`, then `branch-delete` (section 2a); the `GIT_OP`
   events returned by the script are written through
   `dev-loop-wal.mjs append --event GIT_OP`. Task branches with commits are kept
   (section 6, point 4).

Semantics: `INTEGRATED` = staged without a commit. `DONE` = a commit that passed
review.

## 5. Pause

1. New Git operations are not started; started ones are completed.
2. Worktrees and branches are preserved; task statuses are not mutated.
3. Uncommitted changes remain in the worktree; the coder commits WIP before stop when
   possible.
4. `PAUSED` event with the list of preserved worktrees.

## 6. Cancel

1. Active agents are stopped (stop timeout — 2 minutes, configurable; then forced, event in
   log.md). A forced stop does not delete worktrees and does not lose uncommitted
   changes.
2. Uncommitted changes are preserved: a WIP commit into the task branch — by the coder
   on stop, otherwise by Orchestrator on cleanup. Do not lose uncommitted changes.
3. Only the cycle's worktrees named in both `state.yaml` and the guard-script
   registry are deleted, by `worktree-remove` (section 2a). The cycle root is never
   deleted.
4. Task branches with commits are preserved — attempt results are in them (keep
   policy). They are evidence, not garbage: an unmerged branch makes `branch-delete`
   (`git branch -d`) refuse and the branch stays. The terminal finalization `GIT_OP`
   detail carries the machine-readable list
   `task_branches=<branch>[,<branch>...]`; /dev-loop status renders the saved
   branches from these `GIT_OP` details.
5. The working branch is preserved with all integrated commits.
6. User resources are not touched: own ones are identified per state.yaml.
7. Rollback is not performed. Status CANCELLED, event, final notification: preserved
   branches, deleted worktrees, working branch state.

## 7. Safety rules

1. Do not touch, commit, or stash the user's uncommitted changes. Their presence is a
   blocker of the Readiness Check for cycle start.
2. Working branch: history rewrite is prohibited — `commit --amend`, `rebase`,
   `reset --hard` on the working branch are not applied.
3. Task branch: `rebase` is allowed only to Integration Agent on conflict resolution.
4. Resource deletion — only through `scripts/dev-loop-fs.mjs` (section 2a), only for
   worktrees named in both `state.yaml` and the script registry, and only after a
   recorded event in log.md.
5. Every Git operation by Orchestrator ends with a `GIT_OP` event: what, on what, result.
   `root-resolve` is the exception: its result is recorded by the `ROOT_RESOLVED` event
   (`state-schema.md`, section 4). Integration staging and task-branch commits
   additionally carry `verdict_ref` (section 4).
6. `push` is not performed at any stage; work is strictly local. The single exception:
   finalization with `integration.strategy: pr` (section 8c) pushes the working
   branch to the remote fixed in `state.yaml` — that push only, that branch only.
7. Other parallel changes do not enter a task's commit: work is done in an isolated
   worktree from the branch point.
8. Destructive operations are confined to the guard script. Prohibited for every
   agent: `rm -rf`, `rm -r`, `Remove-Item -Recurse`, `rmdir /s`,
   `[System.IO.Directory]::Delete(path, true)`, `git clean`, `git reset --hard`,
   `git worktree remove --force`, and any deletion outside the task worktree. An
   empty, relative or unresolvable path is a stop. A refusal of the script is
   reported as a blocker and is never worked around.
9. Recovery after an out-of-bound deletion: stop writing to the affected disk; check
   Windows shadow copies and restore points, File History and cloud version history;
   for a repository, `git reflog` and `git fsck --lost-found`.

### 7a. Planning artifacts commit

At PLAN_READY the planning output enters the base-branch history before `plan_base`
is fixed (`commands/plan.md` step 10, `commands/exec.md` step 9), when the planning
provider's artifact lives in the versioned tree (`providers/index.md`; for the
openspec provider the change directory `openspec/changes/<planning_ref>/`). Purpose:
the exec continuation guard then compares `plan_base` with a HEAD that already
contains the cycle's own planning commit — the plan does not appear to be "made
against older code" because of its own artifacts. Owner — Orchestrator.

The mechanics are the `plan-artifacts-commit` command (`--plan`, repeated
`--artifact <repo-relative-path>`); it acts only on the base branch in the main
checkout.

1. A provider artifact of the cycle exists (`planning_ref` is not `null`) →
   Orchestrator passes exactly the artifact paths created or modified by this cycle's
   planning. The command validates the constant allowlist (`dev-loop/`, `openspec/`;
   `.execution/**` is refused), stages them per path — never a broad `git add` — skips
   git-ignored and absent paths (recording each skip), commits onto the base branch,
   and returns a `GIT_OP` event with the commit hash, the staged paths and the skips.
   The normative subject is `[<plan-id>] planning artifacts`; the body is:
   `cycle: <plan-id>`, `provider: <planning_provider>`, `artifact: <planning_ref>`,
   `details: .execution/<plan-id>/`. With a non-null `planning_ref` and no
   `--artifact` flag the command refuses `missing_argument` (the agent must declare
   the provider artifact paths); the paths are never guessed.
2. No versioned artifact (provider `builtin`, `planning_ref` `null`) → the command
   returns `committed:false`, `reason:no_artifact_ref` (a legal outcome, not a
   refusal); no commit is made. The same legal no-commit outcome applies when every
   declared artifact path is git-ignored or absent (`reason:no_staged_paths`, the
   actual `skipped[]` is returned). The fact and the reason are recorded in the detail
   of the `PLAN_READY` event; `plan_base` is fixed to the current base-branch HEAD.
3. Selective staging only. Only the declared artifact paths may be dirty; any other
   record outside `.execution/**` is `tree_not_clean`. The user's uncommitted changes
   (rule 1) are not staged, stashed, or committed; `push` is not performed (rule 6).
4. `plan_base` is fixed to the base-branch HEAD after this section: with the artifact
   committed, `plan_base` is the artifact commit itself. `.execution/` is never
   committed by the Loop (`state-schema.md`, section 1: the user is responsible for
   excluding it).

## 8. Post-cycle finalization (integration into base)

Finalization happens after the cycle reaches `COMPLETED`. It integrates the cycle's
verified working branch into `base_branch` by the strategy fixed in `state.yaml` at
cycle creation (`integration.strategy`, resolved from `dev-loop/config.yaml`;
default `squash`). It is not part of a task attempt and does not change any task
status.

Common preconditions (every mutating strategy; checked by `finalize` before any
change):

1. All Completion Criteria hold; the working tree of the repository's current branch
   has no uncommitted changes unrelated to the Loop (records under `.execution/**`
   are the known runtime resources). User changes are a blocker; they are not stashed
   or committed by the Loop.
2. Base and working branches come from `state.yaml` (`base_branch`,
   `working_branch`); the strategy comes from `integration.strategy`.
3. The finalization commit subject comes from the `finalization_subject` template
   fixed in `state.yaml` (default reproduces
   `[<plan-id>] Final integration of execution cycle`); the commit body stays
   normative: plan version, the list of task commits from the working branch, the
   gate round used, and a link to `.execution/<plan-id>/`.

Finalization is executed by `finalize --plan <plan-id> --strategy
squash|merge-no-ff|pr|noop [--phase ...] [--return-to working|base|current]`.
`--return-to` defaults to `working`, is fixed before finalization and is written into
every `GIT_OP`; it is applied in the `commit`, `reset` and `abort` phases. Phases:

| Strategy | Phases | Meaning |
|---|---|---|
| `squash` | `stage`, `reset`, `commit` | stage the squash-merge; reset a red staged state; commit on green |
| `merge-no-ff` | `stage`, `abort`, `commit` | stage the merge; abort a started merge; commit on green |
| `pr` | — | one call: push the working branch, return `next:create-pr` |
| `noop` | — | guard/marker exit, no git operation and no event |

The terminal `GIT_OP` of the `commit` and `pr` strategies carries
`task_branches=<branch>[,<branch>...]` (section 6, point 4).

### 8a. Strategy `squash` (default)

1. `finalize --strategy squash --phase stage`: the command checks out
   `<base_branch>` in the main checkout (not in a task worktree) and refuses a
   non-empty staging area or a foreign worktree change.
2. `git merge --squash <working_branch>`: staged, no commit.
3. Conflict: the command exits 3 with `conflicts[]` and a conflict-fact `GIT_OP`;
   attempt no autonomous conflict resolution. The staged state is left untouched for
   the user (or route via Integration Agent only by an explicit follow-up; this is
   not a task attempt). The working branch and `.execution/` are preserved.
4. Run the project's full verification suite on the staged state.
5. Red tests: `finalize --strategy squash --phase reset` returns the staged paths to
   HEAD (unmerged entries are refused: `conflict_not_reset_route` — escalate instead)
   and applies the chosen return-to; the working branch is not affected; the cycle
   remains `COMPLETED`, but finalization is recorded as failed (`GIT_OP`) and the
   local base branch is returned to its pre-finalization commit. Escalate as a
   PLAN/EXTERNAL block outside the cycle; do not silently leave partial work.
6. Green tests: `finalize --strategy squash --phase commit` commits with the
   templated subject and the normative body. No `push`.
7. The return target (`--return-to working|base|current`, default `working`) is chosen
   and recorded before finalization and must be stated in `GIT_OP`. By default the
   command returns to `working_branch` after the commit so the cycle's preserved
   branch remains checked out.

### 8b. Strategy `merge-no-ff`

Same staged-verification pattern as `squash`; the per-task commit history of the
working branch enters the base branch.

1. `finalize --strategy merge-no-ff --phase stage`: checks out `<base_branch>` in the
   main checkout (not in a task worktree).
2. `git merge --no-ff --no-commit <working_branch>`: the merge result is staged, no
   commit.
3. Conflict: the same route as `squash` step 3 (exit 3, `conflicts[]`, `GIT_OP`, no
   autonomous resolution; `finalize --phase abort` only to undo the started merge on
   an explicit follow-up).
4. Run the project's full verification suite on the staged state.
5. Red tests: `finalize --strategy merge-no-ff --phase abort` — the base branch
   returns to its pre-finalization commit; the working branch is not affected. The
   cycle remains `COMPLETED`; finalization is recorded as failed (`GIT_OP`) and
   escalated as a PLAN/EXTERNAL block outside the cycle — the same as `squash`
   step 5.
6. Green tests: `finalize --strategy merge-no-ff --phase commit` commits with the
   templated subject and the normative body; the merge commit preserves the working
   branch's per-task commits in the base history. No `push`.
7. The return-branch choice — as in `squash` step 7.

### 8c. Strategy `pr`

1. Preconditions, checked by the single `finalize --strategy pr` call: the remote
   fixed in `state.yaml` (`integration.remote`) is configured and reachable; HEAD is
   the working branch; staging is empty and the tree is clean outside
   `.execution/**`. Unreachable remote → `remote_unreachable` (exit 3, EXTERNAL
   blocker); no local finalization attempt is made.
2. The command pushes `refs/heads/<working_branch>:refs/heads/<working_branch>` to
   that remote — the single permitted push (section 7, rule 6), one refspec, no force.
   A non-fast-forward push fails with `push_failed` (exit 3); force is never
   substituted.
3. The command returns `next:"create-pr"`. Create the PR via the platform tooling
   available in the project (for example the platform CLI). Tooling absent → EXTERNAL
   blocker; the pushed branch remains for the user.
4. The Loop ends at the created PR: merging happens on the platform, outside the
   Loop's mechanics. The COMPLETED notification carries the PR reference;
   `index.md` records the PR reference instead of the base-branch commit hash.
5. The push `GIT_OP` is returned by the script and appended by the agent; the PR
   creation is recorded by the agent as a `GIT_OP` too.

### 8d. Strategy `noop`

No finalization is performed. The Orchestrator calls
`finalize --strategy noop` as a marker: the command checks the strategy and
`COMPLETED` status and returns `{"noop":true}` without any git operation or event.
The working branch and `.execution/` are preserved; the COMPLETED notification states
explicitly that the working branch is not merged and names it. `index.md` records
`not merged (noop)`. This strategy is rejected at batch start (`batch-schema.md`,
section 7).

### Closing rules (every strategy)

1. Cleanup after finalization: task branches and worktrees were already deleted at
   task `DONE` (section 2a); task branches with commits are kept as evidence (section
   6, point 4); the working branch and `.execution/` are preserved; `index.md` gets
   the final base-branch commit hash (or the PR reference, or the noop record) and the
   completion date. The cycle root is never deleted: the Loop does not delete
   `worktrees_root`, its parents or any directory under the temp base.
2. The working branch is never force-deleted or rewritten; if the user later merges
   through an external tool, the Loop's commit in `base_branch` remains the single
   squash point (section 1).
3. Every finalization operation ends with a `GIT_OP` event: what, on what, result.
   This includes the `reset` and `abort` phases (with the recorded `return-to`) and the
   failure outcomes (`merge_failed`, `push_failed`, `remote_unreachable`); the
   terminal event of `commit`/`pr` carries `task_branches=<list>`.