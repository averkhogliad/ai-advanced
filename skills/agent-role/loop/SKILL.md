---
name: execution-loop
description: >
  Managed execution of a prepared task specification through specialized AI agents:
  readiness check, planning, parallel coders in isolated worktrees, independent review,
  staged squash-merge integration, final quality gate, state persistence and recovery.
  Located inside the agent-role Skill; uses its professional roles and specializations.
license: MIT
compatibility: opencode
metadata:
  layer: project
  parent: agent-role
---

# Execution Loop

## 1. Purpose and boundaries

Execution Loop is a process layer over the existing `agent-role` system. It does not
replace or duplicate professional roles, specializations, Domain Profiles, or Workflows.
Loop process roles (`loop/roles/`) bind process duties; professional roles supply the
competence.

Single source rules — no duplication:

- Process algorithm: `../../workflows/execution-loop.md`
- Commands and user notifications: `commands.md`
- Process role contracts: `loop/roles/`
- State, storage, WAL protocol: `references/state-schema.md`
- States and transitions: `references/state-machine.md`
- Input/output formats: `references/agent-contracts.md`
- Git operations: `references/git-lifecycle.md`

If a rule appears in two places, the dedicated reference file wins; report the
duplication as a defect of this Skill.

## 2. When to load

Load this document when the user invokes an Execution Loop command
(`/execute-loop`, `/status`, `/pause-loop`, `/resume-loop`, `/cancel-loop`) or when an
active Loop session requires Orchestrator behavior.

## 3. Loading order

1. Read `commands.md` — resolve the invoked command and follow its steps.
2. Read `roles/orchestrator.md` — the command executor.
3. Read references on demand per the command's steps:
   - state changes → `references/state-schema.md`, `references/state-machine.md`;
   - git operations → `references/git-lifecycle.md`;
   - report handling → `references/agent-contracts.md`.
4. Subagent roles (`roles/planner.md`, `roles/coder.md`, `roles/reviewer.md`,
   `roles/qa-engineer.md`, `roles/integration-agent.md`) are loaded in their own
   independent sessions, not in the Orchestrator session.

Do not read all files upfront; load per operation. Do not reconstruct instructions
from memory if a file cannot be read — report the failure.

## 4. Session and context rules

- Every agent works in an independent session. No shared context between sessions.
- Replay context for a new session is defined per role in
  `references/agent-contracts.md`, section 3.
- Source of truth is `.execution/` files, not session history.

## 5. Professional roles

Loop roles activate professional roles from the parent Skill: Coder —
`senior-developer` plus a mandatory specialization from the task; QA — `qa-engineer`
plus a mandatory specialization; Integration Agent — `senior-developer` with a fitting
specialization; Planner consults `software-architect`/`system-analyst` when needed.
Orchestrator uses no professional role.

Specialization resolution follows the parent Skill: `roles/index.md`,
`specializations/index.md`.

## 6. Confirmation protocol inside the Loop

The start Approval covers all work inside the Loop: mutations within the task branch,
own worktree, and checks of the assigned task. Inside the Loop, step-by-step user
confirmations are replaced by the boundaries defined in `roles/coder.md`
("Confirmation protocol inside the Loop") and enforced by the cycle mechanics: tests,
independent review, integration review, final gate.

Exceptions requiring separate user confirmation — routed as PLAN blockers, never
performed autonomously: material changes to the task specification (requirements, goals,
scope, acceptance criteria) and changes to project Specs. Clarifications within the
original requirements, decomposition, order, dependencies and technical approach are
within Planner authority (`roles/planner.md`) and do not block the cycle. Everything
outside the granted boundaries is a blocker, not an autonomous decision.