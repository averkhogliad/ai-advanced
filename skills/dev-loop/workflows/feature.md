# Workflow: Feature

## Metadata

- id: `feature`
- name: Feature Implementation
- purpose: deliver a feature from a request to a verified result with acceptance criteria met in all states
- version: 1
- scope: from a feature request to a verified, reviewed implementation
- owner: the executing agent (session lead)
- participants: requirements-analysis competence (statement), development competence (+ specialization) (implementation), testing competence (+ specialization) (verification)
- related: the session role-routing rule (competence binding), `review.md`

## Preconditions

| # | Condition | On failure |
|---|---|---|
| 1 | The request is expressible as a requirement artifact (statement) | clarify first; no implementation without a statement |
| 2 | Project Rules and conventions accessible | reject with the reason |

## Inputs

Feature request; project Rules; existing code and tests.

## Outputs

Implemented and reviewed feature; verification report per acceptance criterion.

## Phases

### 1. Statement

Requirement artifact per the requirements-analysis competence template (15 sections). Mandatory: Goals
and Non-Goals, Scope and Out of Scope, states and flows beyond the happy path,
acceptance criteria, risks. The negative scope — what must not change — is part of the
statement and is carried through all phases.
Material gaps — clarifying questions to the user; the workflow does not start.

### 2. Plan

Decompose into slices/tasks: observable result per task, acceptance criteria in all
states (loading/empty/error/boundary where applicable), dependencies, executor
specialization. Per-slice dependency rules (which layer may call which) come from
project Rules; the plan does not invent them. Traceability: task — requirement.

### 3. Implement

Per slice, through the module's public seam, following project Rules. Per-slice checks
with evidence (command, exit code, verbatim marker per the resolved development
competence's verification method).
Each stage with side effects (build, tests, migrations) — per `confirmation.md`.

### 4. Review

`review.md` (code review workflow) on the feature diff; findings by severity; blocking
findings are fixed before completion.

### 5. Verify

Acceptance criteria — per item, actual result: all states implemented, not only the
populated path; the negative scope holds — nothing outside the statement changed; usage
scenarios pass with evidence.

### 6. Report

Summary, files, validation evidence, deviations from the statement, open questions,
deferred items.

## Definition of Ready / Done

- DoR: the statement is complete (all template sections or justified N/A); acceptance
  criteria are checkable.
- DoD: acceptance criteria per item with evidence; review without blocking findings;
  the negative scope holds; all states covered.

## Rules

1. No implementation before the statement is confirmed by the user.
2. A behavior change outside the statement is a scope violation: stop and report.
3. A criteria set covering only the happy path is a material gap — a statement defect.