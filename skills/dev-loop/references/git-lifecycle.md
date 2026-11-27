# Dev Loop Git Lifecycle

## Metadata

- id: `dev-loop-git-lifecycle`
- version: 2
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

## 2. Worktree

1. One worktree per active task; created at `READY → RUNNING`, path under
   `worktrees_root`.
2. `worktrees_root` — a directory outside the user's repository; fixed in state.yaml;
   the project's .gitignore is not changed.
3. The worktree holds code only. Reports, progress logs, and state files are written to
   `.execution/` (via `execution_dir`), never into the worktree. Reuse (REWORK) and
   deletion (DONE) of a worktree do not affect them.
4. REWORK of the same task — the worktree is reused, reset to the new task branch.
5. Deletion — after `DONE` (the task branch and worktree are no longer needed; history
   is in `.execution/`).
6. User worktrees are not identified by name — only own ones per state.yaml.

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
7. Review pass: commit into the working branch — `git commit`, message
   `[<task-id>] <title>`, body: link to the plan, attempt number, review verdict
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
6. `push` is not performed at any stage; work is strictly local.
7. Other parallel changes do not enter a task's commit: work is done in an isolated
   worktree from the branch point.

## 8. Post-cycle finalization (merge into base)

Finalization happens after the cycle reaches `COMPLETED`. It integrates the cycle's
verified working branch into `base_branch`. It is not part of a task attempt and does
not change any task status. Loop work remains local (`push` is still prohibited).

1. Precondition: all Completion Criteria hold; the working tree of the repository's
   current branch has no uncommitted changes unrelated to the Loop. User changes are
   a blocker; they are not stashed or committed by the Loop.
2. Base and working branches come from `state.yaml` (`base_branch`,
   `working_branch`).
3. Procedure:
   a. `git checkout <base_branch>` in the repository (not in a task worktree).
   b. `git merge --squash <working_branch>`: staged, no commit.
   c. Conflict: stop; attempt no autonomous conflict resolution. Record `GIT_OP`
      with the conflict and leave the staged state untouched for the user (or route
      via Integration Agent only by an explicit follow-up; this is not a task
      attempt). The working branch and `.execution/` are preserved.
   d. Run the project's full verification suite on the staged state.
   e. Red tests: `git restore --staged .` + `git checkout -- .`; the working branch
      is not affected; the cycle remains `COMPLETED`, but finalization is recorded
      as failed (`GIT_OP`) and the local base branch is returned to its pre-finalization
      commit. Escalate as a PLAN/EXTERNAL block outside the cycle; do not silently
      leave partial work.
   f. Green tests: `git commit` with message
      `[<plan-id>] Final integration of execution cycle` and a body containing the
      plan version, the list of task commits from the working branch, the gate round
      used, and a link to `.execution/<plan-id>/`. No `push`.
   g. `git checkout <working_branch>` (or stay on base — recorded in the event) is
      chosen and recorded before finalization; the chosen target branch must be stated
      in `GIT_OP`. By default: return to `working_branch` after the commit so the
      cycle's preserved branch remains checked out.
4. Cleanup after finalization: task branches and worktrees were already deleted at
   task `DONE`; the working branch and `.execution/` are preserved; `index.md` gets
   the final base-branch commit hash and the completion date.
5. The working branch is never force-deleted or rewritten; if the user later merges
   through an external tool, the Loop's commit in `base_branch` remains the single
   squash point (`git-lifecycle.md`, section 1).
6. Every finalization operation ends with a `GIT_OP` event: what, on what, result.