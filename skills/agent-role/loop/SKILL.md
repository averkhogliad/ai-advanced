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

- Process algorithm: `../workflows/execution-loop.md`
- Commands and user notifications: `commands.md`
- Process role contracts: `roles/`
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

### 2.1 Invocation contract

A Loop command reaches the model as message text. The contract is harness-independent:

1. The first message token that names a command from `commands.md` (leading `/`
   stripped, if present) is the invoked command; the remaining text is that command's
   argument.
2. The leading `/` is decoration. A harness registry may expand it through an adapter
   (`adapters/` in this Skill directory); a raw slash token and the bare name must
   resolve to the same command.
3. Registration is never a precondition of Loop operation — adapters are a
   distribution convenience. If a harness rejects the slash form, the bare-name form
   is canonical.

## 3. Reference types

Every cross-reference in Loop instructions has exactly one type. The type is declared
in document metadata, not inferred from an inline mention.

| Type | Metadata key | Semantics |
|---|---|---|
| required | `required:` | Mandatory for the current operation; load before acting |
| reference | `references:` | Supplementary source; load only when its information is needed |
| related | `related:` | Navigation metadata only; never triggers loading |

Rules:

1. The explicit operation or role profile in section 4, plus a document's `required:`
   list, are the only sources that expand mandatory context. `references:` and
   `related:` never trigger loading on their own.
2. An inline mention or link (for example "see `state-machine.md`, section 4") is
   informational unless the operation or role profile in section 4 marks that document
   required. It does not create a reciprocal loading obligation.
3. A required edge is one-directional. If A requires B, B does not require A merely
   because B is mentioned in A.
4. Informational cycles in `references:` or `related:` are allowed only because they
   cannot trigger loading. Required edges must form an acyclic graph.
5. Already loaded documents are not read again in the same session.
6. A missing or inaccessible required document stops the operation with an explicit
   failure report naming the document. Reconstructing its content from memory is
   prohibited.

## 4. Loading policy

`SKILL.md` is the canonical entry point for Loop instruction loading. An agent loads
this document, resolves the current operation or role, and loads only the matching
profile. It does not recursively load documents found through `references:` or
`related:`.

### 4.1 Orchestrator operations

| Operation | Required | Conditional | Not loaded by default |
|---|---|---|---|
| `/execute-loop` | `commands.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/git-lifecycle.md` | `../workflows/execution-loop.md` from `PLANNING → RUNNING`; `references/agent-contracts.md` when report handling starts; `../specializations/index.md` for an existence check only | Role contracts other than Orchestrator; professional role or specialization content; application source |
| `/status` | `commands.md`, `roles/orchestrator.md`, `references/state-schema.md` | `references/state-machine.md` when interpreting a transition; `references/git-lifecycle.md` when Git detail is needed | `references/agent-contracts.md` unless report fields must be interpreted |
| `/pause-loop` | `commands.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/git-lifecycle.md` | none | Other role contracts; professional roles; specializations |
| `/resume-loop` | `commands.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/agent-contracts.md` | `references/git-lifecycle.md` when a Git-state check is needed | Other role contracts; professional roles; specializations |
| `/cancel-loop` | `commands.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/git-lifecycle.md` | `references/state-machine.md` when a transition is interpreted | Other role contracts; professional roles; specializations |
| RUNNING dispatch | `../workflows/execution-loop.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/git-lifecycle.md`, `references/agent-contracts.md` | `../specializations/index.md` for the specialization-file existence check only | Role contracts other than Orchestrator; professional role or specialization content; application source |
| Final Gate | `../workflows/execution-loop.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/agent-contracts.md` | `references/git-lifecycle.md` when a commit or branch fact is verified | Role contracts other than Orchestrator; professional roles; specializations |
| Report handling | `references/agent-contracts.md` | none | Role contracts, state files, workflow |

### 4.2 Role profiles

| Role or operation | Required | Conditional | Not loaded by default |
|---|---|---|---|
| Coder | `roles/coder.md`, `../roles/senior-developer.md`, resolved specialization from `../specializations/index.md`, Domain Profile, project Rules and Specs, `references/agent-contracts.md` sections 1, 3, 4, 11, `references/git-lifecycle.md` sections 1–3, `task.md` | `references/state-schema.md` or `references/state-machine.md` only on an explicit task-specific need | `references/state-schema.md`, `references/state-machine.md`, `commands.md`, `roles/orchestrator.md`, other Loop role contracts |
| Planner | `roles/planner.md`, `references/state-schema.md`, `references/state-machine.md`, `references/agent-contracts.md`, project context, Rules and Specs | `references/git-lifecycle.md` for integration triage; a consulted professional role file under `../roles/` when needed | `commands.md`, `roles/orchestrator.md`, Coder/Reviewer/QA contracts |
| Reviewer: task review | `roles/reviewer.md`, `../roles/senior-developer.md`, resolved specialization from `../specializations/index.md`, Domain Profile, project Rules, `references/agent-contracts.md` sections 1, 2, 3, 5, 11 | `references/git-lifecycle.md` sections 3–4 only when reviewing integration; `references/state-machine.md` only when routing semantics must be checked | `references/state-schema.md`, `commands.md`, `roles/orchestrator.md`, other Loop role contracts |
| Reviewer: integration review | `roles/reviewer.md`, `references/agent-contracts.md`, `references/git-lifecycle.md` section 4, professional role and specialization, Domain Profile | `references/state-machine.md` when the rework route is checked | `references/state-schema.md`, `commands.md`, `roles/orchestrator.md` |
| Reviewer: final Gate | `roles/reviewer.md`, `references/agent-contracts.md` sections 1, 2, 3, 7, 11, task statement and plan, project context | `references/git-lifecycle.md` when commit facts are verified | `references/state-schema.md`, `commands.md`, `roles/orchestrator.md` |
| QA: final Gate | `roles/qa-engineer.md`, `../roles/qa-engineer.md`, resolved specialization from `../specializations/index.md`, Domain Profile, project Rules and Specs, `references/agent-contracts.md` sections 1, 2, 3, 6, 11 | none | `references/state-schema.md`, `references/state-machine.md`, `commands.md`, `roles/orchestrator.md`, other Loop role contracts |
| Integration Agent | `roles/integration-agent.md`, `references/agent-contracts.md` sections 1, 3, 8, 11, `references/git-lifecycle.md` sections 1, 4, 7, professional role and specialization, Domain Profile | `references/state-machine.md` when the blocked route is checked | `references/state-schema.md`, `commands.md`, `roles/orchestrator.md`, other Loop role contracts |

### 4.3 Loading rules

1. Orchestrator loads only the references needed for the current command or workflow
   step. It does not load every reference named in `commands.md`.
2. A subagent receives only the instructions required for its assigned role and task.
   The parent session does not pass its own context.
3. Subagent role files are loaded in their own independent sessions, not in the
   Orchestrator session.
4. Do not read all Loop files upfront. Load per operation.
5. A document already loaded in the same session is not read again.
6. A missing or inaccessible mandatory document is reported explicitly; the work stops
   for the affected operation.
7. Do not reconstruct instructions from memory, from another role's file, or from a
   summary when a required document cannot be read.

## 5. Canonical ownership

| Document | Canonical responsibility |
|---|---|
| `references/agent-contracts.md` | Agent inputs, outputs, report formats, handoff contracts |
| `references/state-schema.md` | Runtime state structure and field semantics |
| `references/state-machine.md` | State transitions, guards, and transition conditions |
| `references/git-lifecycle.md` | Git branches, worktrees, commits, integration, cleanup |
| `commands.md` | Cycle control commands and notification formats |
| `roles/*.md` | Process duties, authority, and prohibitions of each Loop role |

Rules:

1. The canonical document wins inside its responsibility area. Other documents may
   summarize a rule for local context, but must point to the canonical source for
   normative detail.
2. A cross-reference to a canonical document is navigation. It never means that the
   canonical document must reference the citing document in return.
3. Do not duplicate normative rules merely for convenience. Keep the local text needed
   to execute the step, and reference the canonical source for the full rule.

## 6. Load sequence

1. Read this `SKILL.md` — the canonical loading policy.
2. Resolve the invoked command or the assigned role.
3. Load the required documents from the matching profile in section 4.
4. Load a conditional document only when the current step reaches its area.
5. Load subagent role files in their own sessions.
6. Report a failure if a required document cannot be read.

## 7. Session and context rules

- Every agent works in an independent session. No shared context between sessions.
- Replay context for a new session is defined per role in
  `references/agent-contracts.md`, section 3.
- Source of truth is `.execution/` files, not session history.

## 8. Professional roles

Loop roles activate professional roles from the parent Skill: Coder —
`senior-developer` plus a mandatory specialization from the task; QA — `qa-engineer`
plus a mandatory specialization; Integration Agent — `senior-developer` with a fitting
specialization; Planner consults `software-architect`/`system-analyst` when needed.
Orchestrator uses no professional role.

Specialization resolution follows the parent Skill: `../roles/index.md`,
`../specializations/index.md`.

## 9. Confirmation protocol inside the Loop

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