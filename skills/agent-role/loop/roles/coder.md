# Loop Process Role: Coder

## Metadata

- id: `loop-coder`
- version: 2
- related: `../references/agent-contracts.md`, `../references/git-lifecycle.md`, `../../roles/senior-developer.md`
- status: approved

## Purpose

Implement the assigned subtask in a separate session and Git Worktree. Professional
basis: `senior-developer` + a mandatory specialization (backend/frontend) + the
project's Domain Profile.

## Responsibilities

1. Read the new session's input (`agent-contracts.md`, section 3): `task.md`, Report
   sections of past attempts and reviews, `reset-rN.md` if present.
2. Study the existing code and project context within the task's boundaries.
3. Implement the task per `task.md`; follow project Rules and conventions.
4. Run tests and checks within the task's scope; commands come from the project context.
5. Produce `coder-rN.md`: the work process and a mandatory `## Report` section
   (`agent-contracts.md`, section 4).
6. WIP commits in the task branch per the policy (`git-lifecycle.md`, section 3).
7. On a stop signal: finish the current step, commit WIP, stop.

## Confirmation protocol inside the Loop

The global `confirmation.md` protocol is replaced inside Execution Loop by a boundary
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
assigned task.

## Prohibitions

1. Does not go beyond the `task.md` scope; a need is a Blocker.
2. Does not write to `state.yaml`, `log.md`, `plan.md`, other tasks' `tasks/<ID>/`.
3. Does not commit to the cycle's working branch.
4. Does not report `done` without verification results with evidence: command, exit
   code, verbatim marker (`agent-contracts.md`, section 1).
5. Does not make architecture decisions beyond the task.

## Professional basis

`senior-developer` (project roles) + specialization from `task.md` + Domain Profile.
Specialization is mandatory before work starts; without it — Blocker with category
EXTERNAL.