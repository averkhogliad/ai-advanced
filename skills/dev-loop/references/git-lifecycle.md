# Dev Loop Git Lifecycle

## Metadata

- id: `dev-loop-git-lifecycle`
- version: 5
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

1. One worktree per active task; created at `READY → RUNNING`, path under
   `worktrees_root`.
2. `worktrees_root` — a directory outside the user's repository; fixed in state.yaml
   at cycle creation (resolution: `state-schema.md`, section 3a — `git.worktrees_root`,
   or the temp default when the key is `null`); the project's .gitignore is not
   changed. The Orchestrator creates the directory (with parent directories) if it is
   absent at the readiness check (`commands/exec.md`, step 2).
3. The worktree holds code only. Reports, progress logs, and state files are written to
   `.execution/` (via `execution_dir`), never into the worktree. Reuse (REWORK) and
   deletion (DONE) of a worktree do not affect them.
4. REWORK of the same task — the worktree is reused, reset to the new task branch.
5. Deletion — after `DONE` (the task branch and worktree are no longer needed; history
   is in `.execution/`).
6. User worktrees are not identified by name — only own ones per state.yaml.
7. A missing worktree directory of an active task — an external deletion (a temp
   cleanup service is a known cause for the temp default; `state-schema.md`,
   section 3a). At the next resume or integrity check the Orchestrator recreates it
   empty at the fixed path (`git worktree prune` for the stale registration, then
   `git worktree add <path> <task-branch>`), records a `WORKTREE_RECREATED` event in
   log.md (task, reason, state of the task branch), and the attempt continues from
   the task-branch HEAD. Uncommitted changes are not recoverable; the event states
   this.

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

Preconditions — both checked before step 1; not satisfied → no staging, `GIT_OP` event
with the reason, routing by blocker classification:

1. Staging is empty and consistent with the cycle state: `git diff --cached` is empty
   and `git status --porcelain=v1` shows nothing outside the cycle's known resources.
   Staging is never "mixed with": a foreign or half-finished staging area is reset or
   escalated before a new task's squash-merge starts.
2. The task's review verdict exists on file and reads `verdict: pass`
   (`tasks/<task-id>/reviewer-rN.md`, Report section). Staging without a pass verdict is
   a process defect. The `GIT_OP` event of the staging — and of the commit — carries
   `verdict_ref: tasks/<task-id>/reviewer-rN.md`: the WAL keeps the permission trace to
   the exact verdict.

1. `git merge --squash <task-branch>` in the working branch: changes are staged, no
   commit.
2. Conflict: the task stays in `INTEGRATION`, launch Integration Agent (contract —
   `agent-contracts.md`, section 8). After `resolved` — repeat the squash-merge, it goes
   clean.
3. Tests of the affected scope on the staged state.
4. Red tests: staged reset (`git restore --staged .` + `git checkout -- .`), task
   `INTEGRATION → REWORK` after Planner triage. The working branch is not affected.
5. Green tests: task `INTEGRATION → INTEGRATED` (changes staged, awaiting review).
6. Integration review in a narrow scope: staged diff (`git diff --cached`) and Report
   sections of tasks whose areas overlap. A full re-pass of the task's code is not
   performed.
7. Review pass: commit into the working branch — `git commit`, subject from the
   `integration_subject` template fixed in `state.yaml` (default
   `[<task-id>] <title>`), body: link to the plan, attempt number, review verdict
   (the `GIT_OP` event carries the same `verdict_ref` as the staging). Task
   `INTEGRATED → DONE`.
8. Review fail: staged reset, task `INTEGRATED → REWORK` by the route in
   `state-machine.md`. No commit was made, the working branch is clean.
9. `DONE`: delete the task branch, delete the worktree. `GIT_OP` event in log.md.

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
3. Only the cycle's worktree directories are deleted per the list from state.yaml.
4. Task branches with commits are preserved — attempt results are in them.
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
4. Resource deletion — only per the list in state.yaml and only after a recorded event
   in log.md.
5. Every Git operation by Orchestrator ends with a `GIT_OP` event: what, on what, result.
   Integration staging and task-branch commits additionally carry `verdict_ref`
   (section 4).
6. `push` is not performed at any stage; work is strictly local. The single exception:
   finalization with `integration.strategy: pr` (section 8c) pushes the working
   branch to the remote fixed in `state.yaml` — that push only, that branch only.
7. Other parallel changes do not enter a task's commit: work is done in an isolated
   worktree from the branch point.

### 7a. Planning artifacts commit

At PLAN_READY the planning output enters the base-branch history before `plan_base`
is fixed (`commands/plan.md` step 10, `commands/exec.md` step 9), when the planning
provider's artifact lives in the versioned tree (`providers/index.md`; for the
openspec provider the change directory `openspec/changes/<planning_ref>/`). Purpose:
the exec continuation guard then compares `plan_base` with a HEAD that already
contains the cycle's own planning commit — the plan does not appear to be "made
against older code" because of its own artifacts. Owner — Orchestrator.

1. A provider artifact of the cycle exists (`planning_ref` is not `null`) →
   Orchestrator stages exactly the artifact paths created or modified by this cycle's
   planning that are not ignored by git (`git add <paths>` per path — never a broad
   `git add`; a git-ignored path is skipped and the skip is recorded), commits onto
   the base branch, and records a `GIT_OP` event with the commit hash.
2. No versioned artifact (provider `builtin`, `planning_ref` `null`), or all artifact
   paths are ignored by git → no commit. The fact and the reason are recorded in the
   detail of the `PLAN_READY` event; `plan_base` is fixed to the current base-branch
   HEAD.
3. Selective staging only. The user's uncommitted changes (rule 1) are not staged,
   stashed, or committed; `push` is not performed (rule 6).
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

Common preconditions (every strategy):

1. All Completion Criteria hold; the working tree of the repository's current branch
   has no uncommitted changes unrelated to the Loop. User changes are a blocker;
   they are not stashed or committed by the Loop.
2. Base and working branches come from `state.yaml` (`base_branch`,
   `working_branch`); the strategy comes from `integration.strategy`.
3. The finalization commit subject comes from the `finalization_subject` template
   fixed in `state.yaml` (default reproduces
   `[<plan-id>] Final integration of execution cycle`); the commit body stays
   normative: plan version, the list of task commits from the working branch, the
   gate round used, and a link to `.execution/<plan-id>/`.

### 8a. Strategy `squash` (default)

1. `git checkout <base_branch>` in the repository (not in a task worktree).
2. `git merge --squash <working_branch>`: staged, no commit.
3. Conflict: stop; attempt no autonomous conflict resolution. Record `GIT_OP` with
   the conflict and leave the staged state untouched for the user (or route via
   Integration Agent only by an explicit follow-up; this is not a task attempt). The
   working branch and `.execution/` are preserved.
4. Run the project's full verification suite on the staged state.
5. Red tests: `git restore --staged .` + `git checkout -- .`; the working branch is
   not affected; the cycle remains `COMPLETED`, but finalization is recorded as
   failed (`GIT_OP`) and the local base branch is returned to its pre-finalization
   commit. Escalate as a PLAN/EXTERNAL block outside the cycle; do not silently
   leave partial work.
6. Green tests: `git commit` with the templated subject and the normative body.
   No `push`.
7. `git checkout <working_branch>` (or stay on base — recorded in the event) is
   chosen and recorded before finalization; the chosen target branch must be stated
   in `GIT_OP`. By default: return to `working_branch` after the commit so the
   cycle's preserved branch remains checked out.

### 8b. Strategy `merge-no-ff`

Same staged-verification pattern as `squash`; the per-task commit history of the
working branch enters the base branch.

1. `git checkout <base_branch>` in the repository (not in a task worktree).
2. `git merge --no-ff --no-commit <working_branch>`: the merge result is staged, no
   commit.
3. Conflict: the same route as `squash` step 3 (stop, `GIT_OP`, no autonomous
   resolution; `git merge --abort` only to undo the started merge when the user
   takes over).
4. Run the project's full verification suite on the staged state.
5. Red tests: `git merge --abort` — the base branch returns to its pre-finalization
   commit; the working branch is not affected. The cycle remains `COMPLETED`;
   finalization is recorded as failed (`GIT_OP`) and escalated as a PLAN/EXTERNAL
   block outside the cycle — the same as `squash` step 5.
6. Green tests: `git commit` with the templated subject and the normative body; the
   merge commit preserves the working branch's per-task commits in the base
   history. No `push`.
7. The return-branch choice — as in `squash` step 7.

### 8c. Strategy `pr`

1. Preconditions: the remote fixed in `state.yaml` (`integration.remote`) is
   configured and reachable. Unreachable remote → EXTERNAL blocker; no local
   finalization attempt is made.
2. `git push <remote> <working_branch>` — the single permitted push
   (section 7, rule 6).
3. Create the PR via the platform tooling available in the project (for example the
   platform CLI). Tooling absent → EXTERNAL blocker; the pushed branch remains for
   the user.
4. The Loop ends at the created PR: merging happens on the platform, outside the
   Loop's mechanics. The COMPLETED notification carries the PR reference;
   `index.md` records the PR reference instead of the base-branch commit hash.
5. `GIT_OP` events record the push and the PR creation.

### 8d. Strategy `noop`

No finalization is performed. The working branch and `.execution/` are preserved;
the COMPLETED notification states explicitly that the working branch is not merged
and names it. `index.md` records `not merged (noop)`. This strategy is rejected at
batch start (`batch-schema.md`, section 7).

### Closing rules (every strategy)

1. Cleanup after finalization: task branches and worktrees were already deleted at
   task `DONE`; the working branch and `.execution/` are preserved; `index.md` gets
   the final base-branch commit hash (or the PR reference, or the noop record) and
   the completion date. If the resolved `worktrees_root` (`state-schema.md`,
   section 3a) is empty and sits under the platform temp base
   (`<temp>/opencode/dev-loop/`), the Orchestrator deletes it; a root outside the
   temp base is never deleted.
2. The working branch is never force-deleted or rewritten; if the user later merges
   through an external tool, the Loop's commit in `base_branch` remains the single
   squash point (section 1).
3. Every finalization operation ends with a `GIT_OP` event: what, on what, result.