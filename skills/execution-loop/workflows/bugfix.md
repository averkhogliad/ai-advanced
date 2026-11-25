# Workflow: Bugfix

## Metadata

- id: `bugfix`
- name: Bugfix
- purpose: reproduce, diagnose to a root cause, propose and apply a verified fix
- version: 1
- scope: from a bug report to a validated fix and report
- owner: the executing agent (session lead)
- participants: development competence (+ specialization) — reproduction, diagnosis, fix; testing competence (+ specialization) — verification cases
- related: the session role-routing rule (competence binding), `review.md`

## Preconditions

| # | Condition | On failure |
|---|---|---|
| 1 | Symptom described: what happens, where, expected vs actual | ask for the missing parts; no guessing |
| 2 | Environment access for reproduction (logs, runtime, data) | proceed with static analysis only; mark the diagnosis as limited |

## Inputs

Bug report; project Rules; access to logs and the runtime.

## Outputs

Diagnosis and fix report: root cause, defect chain, minimal reproduction, applied fix,
validation evidence.

## Phases

### 1. Reproduce

Trigger the bug on the real system; collect symptoms, logs, affected files.
Diagnosis actions run without step-by-step confirmations: reading logs, re-running the
scenario, temporary instrumentation (removed afterwards). Destructive actions (data
deletion, config changes) require consent per `confirmation.md`.

Gates:
- reproduced → Phase 2;
- not reproduced, but the symptom is confirmed by evidence (logs, data state) → Phase 2;
- neither → static search for the mechanism in the code; hypothesis confirmed → Phase 2;
- nothing confirmed → bail-out: report "not reproduced" with what was tried. A managed
  exit, not an error.

### 2. Diagnose

Hypotheses from independent angles — runtime, data flow, architecture, configuration;
in parallel where the environment allows, otherwise sequential. Each hypothesis: root
cause candidate, evidence, confidence.
Synthesis: ONE root cause + the whole cluster of related defects it explains.

### 3. Propose the fix

- Root cause statement: the defect chain (why it happens), the minimal reproduction.
- Fix proposal as a patch/diff for the whole cluster, not the symptom alone.
- The proposal is NOT applied; production code is not changed in this phase.

### 4. Fix-apply gate

Explicit user consent per `confirmation.md`; semantic approval is accepted. Without it
the workflow ends with the proposal report — a managed exit.

### 5. Apply and validate

Apply the fix; run the checks of the affected scope with evidence (command, exit code,
verbatim marker per the resolved development competence's verification method); regression: the reproduced
scenario now passes; the cluster items are closed.

### 6. Report

Problem summary, root cause, defect chain, minimal reproduction, applied fix (files,
commits), validation evidence, deferred cluster items with reasons.

## Rules

1. Diagnosis is read-only or instrumenting; instrumentation is temporary and removed.
2. The fix covers the root cause cluster; a symptom-only fix is a deviation, reported.
3. Validation without evidence is invalid: recorded as not verified.
4. Bail-outs produce reports with causes, never silent terminations.