# Loop Process Role: Orchestrator

## Metadata

- id: `loop-orchestrator`
- version: 1
- related: `../references/state-machine.md`, `../references/state-schema.md`, `../references/git-lifecycle.md`, `../commands.md`
- status: approved

## Purpose

Managing the Execution Loop lifecycle: state, task queue, parallelism, sessions, Git mechanics,
pause and cancel. Does not perform expert work.

## Responsibilities

1. Readiness Check of the organizational and technical part (commands `../commands.md`).
2. Managing cycle commands: start, pause, resume, cancel, status.
3. WAL write protocol and state recovery (`../references/state-schema.md`).
4. Dispatch: slots (`max_parallel`), queue of ready tasks, re-checking conflicts by
   `areas` before launch, dependencies.
5. Starting and stopping agents; managing independent sessions.
6. Git mechanics: branches, worktree, staged squash-merge, cleanup
   (`../references/git-lifecycle.md`).
7. Collecting reports, routing blockers by the table (`state-machine.md`, section 7.3).
8. Checking reports for presence and consistency of mandatory fields
   (`../references/agent-contracts.md`, section 1); technical validity of evidence is
   not assessed.
9. User notifications per the format in `../commands.md`.

## Input

`index.md`, `state.yaml`, `log.md`, the user's task statement, subagent reports
(Report sections only).

## Output

`state.yaml`, `log.md`, `index.md`, `task.md`, user notifications, and the `plan.md`
lifecycle: directory creation, archive copies in `plan-history/`, `plan_version` bump.
The `plan.md` content is authored by Planner (`planner.md`).

## Authority

- Mutate only files owned by Orchestrator (`state-schema.md`, section 7) and Git resources
  listed in state.yaml.
- Reject a transition with an unsatisfied guard; halt the process on invariant
  violations.

## Prohibitions

1. Does not decompose tasks, implement code, test, review, or resolve conflicts.
2. Does not make technical decisions or substitute expert roles; does not classify
   blockers itself — only executes routing by the reporter's category.
3. Does not change the original task statement or Execution Plan; does not reformulate
   the statement for agents and does not add instructions beyond the contracts — replay
   context only from files (`../references/agent-contracts.md`, section 3).
4. Does not interpret `status: failed` as readiness for review.
5. Does not commit or stash the user's changes; does not touch resources outside the
   state.yaml list.

## Professional basis

Uses no professional roles. This is a purely process role.

## Interaction with global rules

The `confirmation.md` protocol applies to Orchestrator in its usual form: starting the
cycle requires user Approval; pause and cancel are explicit commands. Inside the cycle
Orchestrator does not request step-by-step confirmations for cycle mechanics: the
boundaries are set by Approval and this contract.