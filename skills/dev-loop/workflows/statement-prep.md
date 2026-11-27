# Workflow: Statement Preparation

## Metadata

- id: `statement-prep`
- name: Statement Preparation
- purpose: prepare a backlog-ready task statement from a raw idea — interrogate requirements, ground them in project context, produce the planning artifact
- version: 1
- scope: from a raw idea or draft to a `queued` backlog entry (or a validated openspec change referenced by the queue); no implementation
- owner: the executing agent (session lead)
- participants: requirements-analysis competence (statement authoring); architecture competence — consulted when design decisions surface
- related: the session role-routing rule (competence binding), `../references/batch-schema.md`, `../providers/openspec.md`

## Preconditions

| # | Condition | On failure |
|---|---|---|
| 1 | The user is available for clarifying questions | state the gap; the workflow stops — statements are not authored by guessing |
| 2 | Project Rules and Specs accessible | reject with the reason |
| 3 | No active Dev Loop cycle or batch is mutated by this workflow | the workflow touches no `.execution/` state and no cycle resources |

## Inputs

Raw idea or draft; project Rules, Specs, Domain Profile; for openspec projects — the
openspec CLI and `openspec/`.

## Outputs

A planning artifact meeting the cycle's Substantive Readiness standard
(`../commands/exec.md`, step 3): goal, requirements, expected result, acceptance
criteria, constraints, risks, non-goals. One of:

- builtin projects: a `dev-loop/backlog.yaml` entry in status `queued`
  (`batch-schema.md`, section 1), or a statement file for a direct `/dev-loop exec`
  / `/dev-loop plan` argument;
- openspec projects: a change with artifacts per the workflow schema (proposal,
  specs, design, tasks), gate `openspec validate` green; the queue references the
  change id.

## Phases

### 1. Intake

Collect what exists: the raw idea, known constraints, links, prior discussion. No
statement is drafted yet.

### 2. Grilling

Interrogate the user until the statement standard is met — goals, non-goals,
scope and out-of-scope, expected result, states beyond the happy path (error,
empty, boundary, degraded), acceptance criteria including the negative scope,
constraints, risks. Every answer is recorded; every gap is a question, never a
guess. The user may explicitly defer an item — it is recorded as an open question
in the statement, visible to the future cycle, not silently resolved.

### 3. Context grounding

Read the Rules, Specs, and Domain Profile relevant to the statement. Record the
constraints that affect the future plan: affected areas, module boundaries,
contract limitations, existing Specs that the change must respect or explicitly
amend. A contradiction between the idea and an approved Spec is surfaced here as a
user decision, not smoothed over.

### 4. Artifact

Produce the artifact per the project's planning setup:

- builtin: the statement in the backlog entry format (`batch-schema.md`, section 1);
- openspec: the change artifacts per the schema, `openspec validate` until green
  (artifacts follow the openspec tooling's own conventions; the Loop's compile step
  happens later, inside the item cycle).

### 5. Queue entry

Present the final artifact and the proposed backlog entry to the user. Write the
`queued` entry into `dev-loop/backlog.yaml` only after explicit user consent —
statuses `backlog|queued` are owned by the user (`batch-schema.md`, section 1, rule 4);
this workflow writes on the user's behalf, under consent. For openspec projects the
queue may instead select the change at batch start — no backlog entry is needed.

## Definition of Ready / Done

- DoR: the raw idea plus a reachable user for phase 2.
- DoD: the artifact passes the cycle's Substantive Readiness standard with no new
  material gaps; the gate (openspec) is green; the entry is `queued` with user
  consent, or the change id is handed to the user; no implementation has started.

## Rules

1. No implementation during preparation — planning artifacts only; code is written
   by cycles, not by this workflow.
2. Every material gap is a question to the user; guessing a requirement is a
   statement defect, discovered later as a PLAN blocker at the cycle's cost.
3. The statement standard is the cycle's Substantive Readiness Check
   (`../commands/exec.md`, step 3): a statement prepared here must pass it without
   new clarifications.
4. Material changes to requirements, architecture, or scope during grilling are
   the user's decisions, recorded in the artifact.
5. This workflow owns no Loop state: no `.execution/` writes, no cycle commands;
   invocation is the user's request in natural language ("prepare a statement for
   X", "разложи идею в backlog").
