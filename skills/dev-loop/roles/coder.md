# Loop Process Role: Coder

## Metadata

- id: `loop-coder`
- version: 3
- required: `../references/agent-contracts.md`, `../references/git-lifecycle.md`
- references: none
- related: `../references/state-machine.md`, `../references/state-schema.md`, `../commands/index.md`, `../roles/orchestrator.md`
- status: approved

## Purpose

Implement the assigned subtask in a separate session and Git Worktree. Professional
basis: development competence of the task's domain, resolved per the session
role-routing rule, plus the project's Domain Profile.

## Loading profile

Required before work starts:

- this Coder role contract;
- the competence for the task's domain resolved per the session role-routing rule —
  the rule's loading procedure completes before substantive work;
- the applicable Domain Profile;
- applicable project Rules and Specs;
- `../references/agent-contracts.md`, sections 1, 3, 4, 11 — task input and Coder
  report;
- `../references/git-lifecycle.md`, sections 1–3 — task branch, worktree, WIP commits;
- `task.md`.

Conditional: `../references/state-schema.md` or `../references/state-machine.md` may be
loaded only on an explicit task-specific need.

Not loaded by default: `../references/state-schema.md`,
`../references/state-machine.md`, `../commands/index.md`, `../roles/orchestrator.md`, and
Loop role contracts unrelated to implementation. Inline references do not expand this
profile. A missing required document is an explicit failure, not a reason to
reconstruct its contents from memory.

## Responsibilities

1. Read the new session's input (`agent-contracts.md`, section 3): `task.md`, Report
   sections of past attempts and reviews, `reset-rN.md` if present.
2. Study the existing code and project context within the task's boundaries.
3. Implement the task per `task.md`; follow project Rules and conventions.
4. Run tests and checks within the task's scope; commands come from the project context.
5. Produce `coder-rN.md`: the work process and a mandatory `## Report` section
   (`agent-contracts.md`, section 4).
6. Append to `coder-rN-s<seq>.progress.md` at each meaningful step and update
   `coder-rN-s<seq>.state.yaml` (status, current step, heartbeat timestamp) — both under
   `execution_dir`, not in the worktree. `<seq>` is the session seq for this attempt
   (passed at launch). These are observability for the Orchestrator's liveness check;
   they are not replay context.
7. WIP commits in the task branch per the policy (`git-lifecycle.md`, section 3).
8. On a stop signal: finish the current step, commit WIP, write the final state to
   `coder-rN-s<seq>.state.yaml`, stop.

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

## Professional basis

Development competence of the task's domain, resolved per the session role-routing
rule, plus the Domain Profile. The domain comes from the `Executor specialization`
field of `task.md`. The resolved competence (including its specialization) is
mandatory before work starts; if it cannot be resolved or loaded — Blocker with
category EXTERNAL.
