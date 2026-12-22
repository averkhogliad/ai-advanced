---
name: dev-loop
description: >
  Managed execution of a prepared task specification through specialized AI agents:
  readiness check, planning, parallel coders in isolated worktrees, independent review,
  staged squash-merge integration, final quality gate, state persistence and recovery.
  Batch outer loop: a queue of changes executed as sequential cycles with per-item
  integration into the base branch. Integration strategies: squash, merge-no-ff, pr,
  noop. Professional competence is supplied per the session role-routing rule; this
  Skill owns the process only.
license: MIT
compatibility: harness-agnostic (execution capabilities per agent-contracts.md, section 14; per-harness adapters under harnesses/)
version: 0.15.0
status: approved
metadata:
  layer: project
---

# Dev Loop

## 1. Purpose and boundaries

Dev Loop is a process layer. It does not duplicate professional competence,
Domain Profiles, or Workflows. Loop process roles (`roles/`) bind process duties;
professional competence is supplied per the session role-routing rule — the competence
vocabulary and its binding live there.

Glossary: in this Skill the word "role" means a Loop process role only — the process
duty bound by `roles/`. Professional roles are never addressed by name; competences
(development, testing, requirements-analysis, architecture) resolve exclusively per
the session role-routing rule.

Single source rules — no duplication:

- Process algorithm: `workflows/dev-loop.md`
- Session process workflows (outside the Loop): `workflows/index.md` — registry; files per workflow
- Cycle commands: `commands/index.md` — registry, shared command rules, notification formats; behavior per file `commands/<command>.md`
- Planning provider registry: `providers/index.md`
- Process role contracts: `roles/`
- State, storage, WAL protocol: `references/state-schema.md`
- States and transitions: `references/state-machine.md`
- Input/output formats: `references/agent-contracts.md`
- Git operations: `references/git-lifecycle.md`

If a rule appears in two places, the dedicated reference file wins; report the
duplication as a defect of this Skill.

### 1.1 Filesystem boundary

The Loop mutates files only inside four zones; everything else is denied by default
(`references/git-lifecycle.md`, section 7, rule 8):

| Zone | Path | Access |
|---|---|---|
| Repository | `<repo-root>` | per the role contract; `.git` only through git and the guard script |
| Cycle structure | `<repo-root>/.execution/<plan-id>` | created and removed only by `scripts/dev-loop-fs.mjs` |
| Cycle root | `<base>/<plan-id>` — `base` is `git.worktrees_root` or `<temp>/dev-loop` | only `scripts/dev-loop-fs.mjs`; task worktrees live inside |
| Skill directory | `<skill-dir>` | read only |

Rules:

1. Every operation that creates or removes a directory, a worktree or a branch, and
   the staged reset, goes through `node <skill-dir>/scripts/dev-loop-fs.mjs`
   (`references/git-lifecycle.md`, section 2a). The agent passes identifiers, never
   paths.
2. Direct recursive deletion (`rm -rf`, `Remove-Item -Recurse`, `rmdir /s`),
   `git clean`, `git reset --hard` and `git worktree remove --force` are prohibited
   in every role and every session.
3. An empty, relative or unresolvable path is a stop, never a deletion target.
4. A refusal of the guard script (exit 2) or its failure (exit 3) is a blocker
   reported to the user; it is never worked around with a direct command.
5. A destructive action outside the task worktree requires a separate user
   confirmation, whatever the cycle Approval covered.

## 2. When to load

Load this document when the user invokes a Dev Loop command
(`/dev-loop plan`, `/dev-loop exec`, `/dev-loop status`, `/dev-loop pause`,
`/dev-loop resume`, `/dev-loop cancel`, `/dev-loop batch`), when an active Dev Loop
session requires Orchestrator behavior, or when the user requests a session process
workflow listed in `workflows/index.md` (see section 4.4).

### 2.1 Invocation contract

A Dev Loop command reaches the model as message text. The contract is
harness-independent:

1. A command of the `dev-loop` namespace is named by two tokens: the literal
   `dev-loop` and one subcommand of `plan`, `exec`, `status`, `pause`, `resume`,
   `cancel`, `batch` (registry: `commands/index.md`; behavior file:
   `commands/<subcommand>.md`).
   For `exec` the subcommand token is optional: the bare `dev-loop` with the remainder
   text is the `exec` form. The remaining text after the resolved tokens is that
   command's argument.
2. The leading `/` is decoration. A harness registry may expand it through an adapter
   (`harnesses/` in this Skill directory); a raw slash token pair and the bare name
   must resolve to the same command.
3. Registration is never a precondition of Dev Loop operation — the harness stubs are a
   distribution convenience. If a harness rejects the slash form, the bare-name form
   is canonical.
4. A remainder carrying a planning verb (`plan`, `спланируй`, `запланируй`,
   "подготовь план") resolves to the `plan` subcommand, in the slash and bare forms
   alike. `/dev-loop plan` stops at `PLANNED` and never continues into execution
   (`commands/plan.md`); entering `RUNNING` after a completed plan without an
   explicit exec decision of the user is an execution defect, not a command.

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
7. Document metadata declares the existence and type of an edge. The loading profile
   in section 4 owns what is mandatory and with what extent (sections); an edge in
   metadata never restates a loading profile.

## 4. Loading policy

`SKILL.md` is the canonical entry point for Loop instruction loading. An agent loads
this document, resolves the current operation or role, and loads only the matching
profile. It does not recursively load documents found through `references:` or
`related:`.

### 4.1 Orchestrator operations

| Operation | Required | Conditional | Not loaded by default |
|---|---|---|---|
| `/dev-loop plan` | `commands/index.md`, `commands/plan.md`, `commands/exec.md` (steps 2–3), `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/git-lifecycle.md` (section 7a), `providers/index.md`, the resolved provider file from `providers/` | `references/agent-contracts.md` when report handling starts; `roles/planner.md` from step 3 when the in-session Planner duty runs (section 7) | role contracts other than Orchestrator/Planner; professional competence content; application source |
| `/dev-loop exec` | `commands/index.md`, `commands/exec.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/git-lifecycle.md` | `workflows/dev-loop.md` from `PLANNING → RUNNING` (also via the `PLANNED` continuation branch); `references/agent-contracts.md` when report handling starts; `providers/index.md`, the resolved provider file, and `roles/planner.md` when the `PLANNING` stage runs inside `exec` (in-session Planner duty, section 7) | Role contracts other than Orchestrator; professional competence content; application source |
| `/dev-loop status` | `commands/index.md`, `commands/status.md`, `roles/orchestrator.md`, `references/state-schema.md` | `references/state-machine.md` when interpreting a transition; `references/git-lifecycle.md` when Git detail is needed | `references/agent-contracts.md` unless report fields must be interpreted |
| `/dev-loop pause` | `commands/index.md`, `commands/pause.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/git-lifecycle.md` | none | Other role contracts; professional competence content |
| `/dev-loop resume` | `commands/index.md`, `commands/resume.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/agent-contracts.md` | `references/git-lifecycle.md` when a Git-state check is needed | Other role contracts; professional competence content |
| `/dev-loop cancel` | `commands/index.md`, `commands/cancel.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/git-lifecycle.md` | `references/state-machine.md` when a transition is interpreted | Other role contracts; professional competence content |
| `/dev-loop batch` | `commands/index.md`, `commands/batch.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/batch-schema.md`, `references/state-machine.md`, `references/git-lifecycle.md` | `workflows/batch-loop.md` from step 7; `references/agent-contracts.md` when report handling starts; `providers/index.md` and the resolved provider file when the queue source is resolved | Professional competence content; application source |
| Batch dispatch | `workflows/batch-loop.md`, `roles/orchestrator.md`, `references/batch-schema.md`, `references/state-schema.md`, `references/git-lifecycle.md`, `commands/exec.md`, `workflows/dev-loop.md` | `references/state-machine.md` when interpreting a transition; `references/agent-contracts.md` when report handling starts | Other role contracts; professional competence content; application source |
| RUNNING dispatch | `workflows/dev-loop.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/git-lifecycle.md`, `references/agent-contracts.md` | none | Role contracts other than Orchestrator; professional competence content; application source |
| Final Gate | `workflows/dev-loop.md`, `roles/orchestrator.md`, `references/state-schema.md`, `references/state-machine.md`, `references/agent-contracts.md` | `references/git-lifecycle.md` when a commit or branch fact is verified | Role contracts other than Orchestrator; professional competence content; application source |
| Report handling | `references/agent-contracts.md` | none | Role contracts, state files, workflow |

### 4.2 Role profiles

| Role or operation | Required | Conditional | Not loaded by default |
|---|---|---|---|
| Coder | `roles/coder.md`, the session role-routing rule (competence for the task's domain, resolved per the rule's loading procedure), Domain Profile, project Rules and Specs, `references/agent-contracts.md` sections 1, 3, 4, 11, `references/git-lifecycle.md` sections 1–3, `task.md` | `references/state-schema.md` or `references/state-machine.md` only on an explicit task-specific need | `references/state-schema.md`, `references/state-machine.md`, `commands/index.md`, `roles/orchestrator.md`, other Loop role contracts |
| Planner | `roles/planner.md`, `references/state-schema.md`, `references/state-machine.md`, `references/agent-contracts.md`, the resolved provider file from `providers/` (per `providers/index.md`; for `builtin` — the provider contract), project context, Rules and Specs | `references/git-lifecycle.md` for integration triage; a consulted competence per the session role-routing rule when needed | `commands/index.md`, `roles/orchestrator.md`, Coder/Reviewer/QA contracts |
| Reviewer: task review | `roles/reviewer.md`, the session role-routing rule (development competence of the reviewed domain), Domain Profile, project Rules, `references/agent-contracts.md` sections 1, 2, 3, 5, 11 | `references/git-lifecycle.md` sections 3–4 only when reviewing integration; `references/state-machine.md` only when routing semantics must be checked | `references/state-schema.md`, `commands/index.md`, `roles/orchestrator.md`, other Loop role contracts |
| Reviewer: integration review | `roles/reviewer.md`, `references/agent-contracts.md` sections 1, 3, 8, 11, `references/git-lifecycle.md` section 4, the session role-routing rule (development competence of the conflicting areas' domain), Domain Profile | `references/state-machine.md` when the rework route is checked | `references/state-schema.md`, `commands/index.md`, `roles/orchestrator.md` |
| Reviewer: final Gate | `roles/reviewer.md`, `references/agent-contracts.md` sections 1, 2, 3, 7, 11, task statement and plan, project context | `references/git-lifecycle.md` when commit facts are verified | `references/state-schema.md`, `commands/index.md`, `roles/orchestrator.md` |
| Gate QA: final Gate | `roles/gate-qa.md`, the session role-routing rule (testing competence of the plan's domains), Domain Profile, project Rules and Specs, `references/agent-contracts.md` sections 1, 2, 3, 6, 11 | none | `references/state-schema.md`, `references/state-machine.md`, `commands/index.md`, `roles/orchestrator.md`, other Loop role contracts |
| Integration Agent | `roles/integration-agent.md`, `references/agent-contracts.md` sections 1, 3, 8, 11, `references/git-lifecycle.md` sections 1, 4, 7, the session role-routing rule (development competence of the conflicting areas' domain), Domain Profile | `references/state-machine.md` when the blocked route is checked | `references/state-schema.md`, `commands/index.md`, `roles/orchestrator.md`, other Loop role contracts |

### 4.3 Loading rules

1. Orchestrator loads only the references needed for the current command or workflow
   step. It does not load every reference named in `commands/index.md`.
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

### 4.4 Session process workflows (outside the Loop)

| Request | Required | Not loaded by default |
|---|---|---|
| A workflow listed in `workflows/index.md` (code review, bugfix, security review, feature, statement preparation) | `workflows/index.md`, the resolved workflow file, project Rules and Specs relevant to the workflow, the competences named in the workflow's metadata per the session role-routing rule | Loop cycle documents: `workflows/dev-loop.md`, everything under `commands/`, `providers/`, `roles/`, `references/` except what the workflow itself requires |

Session process workflows are not part of the Dev Loop cycle: no `.execution/` state,
no Loop commands and roles. Invocation is the user's request text; no harness stubs.
Confirmations follow the global protocol and the workflow's own phases.

## 5. Canonical ownership

| Document | Canonical responsibility |
|---|---|
| `references/agent-contracts.md` | Agent inputs, outputs, report formats, handoff contracts; execution-model vocabulary (section 14) |
| `references/state-schema.md` | Runtime state structure and field semantics |
| `references/state-machine.md` | State transitions, guards, and transition conditions |
| `references/git-lifecycle.md` | Git branches, worktrees, commits, integration, cleanup |
| `references/batch-schema.md` | Batch layer: backlog format, queue sources, batch.yaml, batch states, failure policy, backlog synchronization |
| `references/config.defaults.yaml` | Default values of the project configuration keys |
| `commands/index.md` | Cycle command registry, shared command rules, notification formats |
| `commands/<command>.md` | The behavior of the cycle command `<command>` |
| `workflows/dev-loop.md` | The Dev Loop process algorithm |
| `workflows/batch-loop.md` | The batch (outer loop) process algorithm |
| `workflows/index.md` | Session process workflow registry (outside the Loop) |
| `providers/index.md` | Planning provider registry and resolution rules |
| `providers/<id>.md` | The planning provider contract of `<id>` |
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
2. Resolve the invoked command, the assigned role, or the requested session process
   workflow (section 4.4).
3. Load the required documents from the matching profile in section 4.
4. Load a conditional document only when the current step reaches its area.
5. Load subagent role files in their own sessions.
6. Report a failure if a required document cannot be read.

## 7. Session and context rules

- Every agent works in an independent session. No shared context between sessions.
- The Planner duty of the `PLANNING` stage (Readiness Check, clarification rounds,
  Approval support, plan authoring, PLANNING gates) and the pre-execution plan
  verification/revision of a parked `PLANNED` cycle are an **in-session duty**: the
  invoking session executes them itself and interacts with the user directly; they are
  never dispatched as a child session (vocabulary: `references/agent-contracts.md`,
  section 14). Rationale: on an asynchronous runtime a child session cannot ask the
  user anything, and before RUNNING no liveness machinery (watchdog, poll) runs — a
  hung or silently dying Planner child stays invisible (2026-12-09 planning
  incidents: 40 minutes of background planning silence; an unseen hung Planner
  child). Child sessions are launched only by the dispatch mechanics from RUNNING.
- Interactive duties of planning deliver their prompts as ordinary session text and
  end the active phase awaiting the user's next message (a suspension by user input;
  vocabulary: `references/agent-contracts.md`, section 14). Clarification rounds, the
  Approval request, and blocker notifications are never held open by a pending
  interactive call: an interactive question tool may decorate the text prompt, but a
  turn parked on a pending call is invisible on a lazily rendering harness and reads
  as a dead session (the 2026-12-09 22:57 planning incident — the open readiness
  question surfaced only after a forced user message).
- Replay context for a new session is defined per role in
  `references/agent-contracts.md`, section 3.
- Source of truth is `.execution/` files, not session history.

## 8. Professional competence

Each Loop role contract states its required competence in the vocabulary of the session
role-routing rule (development, testing, requirements-analysis, architecture). The rule
resolves the (role, domain) pair, owns the loading procedure, and enforces the
specialization precondition in every session, including subagent sessions. Orchestrator
uses no professional competence.

## 9. Confirmation protocol inside the Loop

The start Approval covers all work inside the Loop: mutations within the task branch,
own worktree, and checks of the assigned task. For a cycle started by
`/dev-loop plan`, the same Approval also covers the cycle's files under
`.execution/` and the planning provider's artifacts in the project (per the
provider contract, for example the openspec change directory) — they are planning
output, not scope expansion. Inside the Loop, step-by-step user
confirmations are replaced by the boundaries defined in `roles/coder.md`
("Confirmation protocol inside the Loop") and enforced by the cycle mechanics: tests,
independent review, integration review, final gate.

Exceptions requiring separate user confirmation — routed as PLAN blockers, never
performed autonomously: material changes to the task specification (requirements, goals,
scope, acceptance criteria) and changes to project Specs. Clarifications within the
original requirements, decomposition, order, dependencies and technical approach are
within Planner authority (`roles/planner.md`) and do not block the cycle. Everything
outside the granted boundaries is a blocker, not an autonomous decision.
