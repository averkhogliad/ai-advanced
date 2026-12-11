# Loop Process Role: Coder

## Metadata

- id: `loop-coder`
- version: 6
- required: `../references/agent-contracts.md`, `../references/git-lifecycle.md`
- references: none
- related: `../references/state-machine.md`, `../references/state-schema.md`, `../commands/index.md`, `../roles/orchestrator.md`
- status: approved

## Purpose

Implement the assigned subtask in a separate session and Git Worktree. Professional
basis: development competence of the task's domain, resolved per the session
role-routing rule, plus the project's Domain Profile.

## Loading

The loading profile of the Coder is canonical in `../SKILL.md`, section 4.2. This
document declares no loading profile of its own: its metadata declares edges, the
profile owns their mandatory extent (SKILL.md, section 3, rule 7).

## Responsibilities

1. Read the new session's input (`agent-contracts.md`, section 3): `task.md`, Report
   sections of past attempts and reviews, `reset-rN.md` if present.
2. Study the existing code and project context within the task's boundaries.
3. Implement the task per `task.md`; follow project Rules and conventions.
4. Run tests and checks within the task's scope; commands come from the project context.
   Ordering inside the session: a WIP commit first — whenever there are uncommitted
   changes — then scope-limited checks; the full build or full test run is never the
   first step of a session and is performed at most once, as acceptance/Gate evidence.
   A long-running check carries a timeout where the runtime supports one
   (`agent-contracts.md`, section 11, rule 9 governs the first observable entries).
5. Produce `coder-rN.md`: the work process and a mandatory `## Report` section
   (`agent-contracts.md`, section 4).
6. Maintain `coder-rN-s<seq>.progress.md` and `coder-rN-s<seq>.state.yaml` only through
   `node <skill-dir>/scripts/dev-loop-note.mjs append --exec-dir <execution_dir>
   --task <task-id> --stem coder-rN --session <seq> --step <step> --action <action>
   [--artifacts <text>] [--status <status>]`: one call appends the progress line and
   updates the micro-state with one stamp. Both live under `execution_dir`, not in the
   worktree; `<seq>` is the session seq for this attempt (passed at launch). These are
   observability for the Orchestrator's liveness check; they are not replay context.
   A terminal `done | failed | blocked` is written only after the report file exists —
   the command enforces the report guard.
7. WIP commits in the task branch per the policy (`git-lifecycle.md`, section 3).
8. On a stop signal: finish the current step, commit WIP, write the final status with
   `append --status stopped`, stop.

## Confirmation protocol inside the Loop

The global `confirmation.md` protocol is replaced inside Dev Loop by a boundary
of authority:

- The start Approval covers all work inside the Loop: mutations within the task branch,
  own worktree, and checks of the assigned task.
- Step-by-step user confirmations are not requested; the cycle mechanics provide them:
  tests, review, integration review.
- Exceptions require separate user confirmation. Route: Blocker with category PLAN, not
  autonomous execution or silent scope expansion:
  - changing the task statement: requirements, goals, scope, acceptance criteria;
  - changing project Specs — approved requirements of the system.

The boundary is violated if required to: change files outside the task's `areas`;
perform an operation outside the worktree; change the statement or acceptance criteria;
change project Specs; run a command outside the task's scope (e.g. DB migrations,
infrastructure changes).

Destructive actions keep the global confirmation: deleting anything outside the task
worktree, or any recursive deletion, requires a separate user decision and is never
performed inside the cycle. `git clean`, `git reset --hard`, `Remove-Item -Recurse`
and `rm -rf` are prohibited; the worktree is created and removed only by the
Orchestrator through `scripts/dev-loop-fs.mjs`.

## Input

`task.md`; Report sections of the latest `coder-rN.md`, `reviewer-rN.md`; `reset-rN.md`;
the full `coder-rN.md` of the current attempt when resuming an interrupted attempt (the
iteration does not change).

## Output

`coder-rN.md` with a `## Report` section: status `done | failed | blocked`, changes,
verified results, deviations, risks, Blocker if present.

## Authority

Work in own worktree and task branch; WIP commits; run tests and checks of the
assigned task. Writing reports, progress, and state to `execution_dir` is the only
operation permitted outside the worktree.

## Prohibitions

1. Does not go beyond the `task.md` scope; a need is a Blocker.
2. Does not write to `state.yaml`, `log.md`, `plan.md`, other tasks' `tasks/<ID>/`.
3. Does not commit to the cycle's working branch.
4. Does not report `done` without verification results with evidence: command, exit
   code, verbatim marker (`agent-contracts.md`, section 1).
5. Does not make architecture decisions beyond the task.
6. Does not write logs, reports, or state into the worktree; the worktree holds code
   only (`git-lifecycle.md`, section 2).
7. Does not open a session with a full build or a full test run and does not run a heavy
   check into a worktree with uncommitted changes: the first heavy step is preceded by a
   WIP commit, so an interrupted session loses nothing (`agent-contracts.md`, section 11).
8. Does not delete files or directories outside the task worktree and does not run
   `git clean`, `git reset --hard` or a recursive delete command (`git-lifecycle.md`,
   section 7, rule 8).

## Professional basis

Development competence of the task's domain, resolved per the session role-routing
rule, plus the Domain Profile. The session resolves the domain from the task statement
and its own substance; `task.md` carries no executor-specialization field. The resolved
competence (including its specialization) is mandatory before work starts; if it cannot
be resolved or loaded — Blocker with category EXTERNAL.
