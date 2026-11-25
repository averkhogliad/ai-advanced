# Workflow: Code Review

## Metadata

- id: `code-review`
- name: Code Review
- purpose: independent quality review of a diff with a verdict, without modifying the code
- version: 1
- scope: review of a specific diff (PR, branch, staged changes) up to the verdict and report
- owner: the executing agent (session lead)
- participants: development competence (+ specialization) — architecture, implementation, security lenses; testing competence (+ specialization) — test lens
- related: the session role-routing rule (competence binding), global `confirmation.md`

## Preconditions

| # | Condition | On failure |
|---|---|---|
| 1 | The diff target is defined: `pr:<N>` / `branch <base>` / `staged` | reject, ask for the target |
| 2 | The diff is collectable (repository and tooling accessible) | reject with the reason |

## Inputs

Diff of the target; project Rules and conventions; the change's context (task statement,
if provided).

## Outputs

Review report: findings, verdict, counts. Inline tracker comments — only on explicit
request (a mutation; consent per `confirmation.md`).

## Severity

| Level | Meaning |
|---|---|
| `blocker` | breaks the change's requirement or is dangerous; must be fixed |
| `critical` | a serious defect; fix before merge |
| `major` | a real defect; does not block, must be addressed |
| `minor` | a small defect, a convention violation |
| `info` | an observation, a suggestion |

## Phases

### 1. Collect

Read-only. Collect the diff of the target.
Bail-out: no changes — report "empty diff", return. A managed exit, not an error.

### 2. Lenses

Parallel sessions where the environment allows, otherwise sequential passes. A failure
of one lens does not stop the others: continue with the rest.

| Lens | Focus | Executor |
|---|---|---|
| architecture | boundaries, layering, dependencies, coupling | development competence |
| implementation | idioms, error handling, anti-patterns | development competence |
| security | injection, secrets, auth, unsafe input handling | development competence |
| tests | coverage of changed behavior, edge cases, test quality | testing competence |

Lens rules (the review method of the session's resolved development competence):
- Scope — only the lines changed by this diff; a pre-existing defect is at most INFO.
- Each finding: exact location, verifiable cause, severity, suggestion.

### 3. Synthesis

One pass over all lens outputs:
1. Dedup: one problem in one place — a single finding, the max severity, sources listed.
2. Pre-existing findings leave the blocking set.
3. Adversarial re-check: verify doubtful findings against the code; remove false
   positives.
4. Count by severity.

### 4. Verdict

| Worst finding | Verdict |
|---|---|
| `blocker` / `critical` | `REQUEST_CHANGES` |
| `major` | `COMMENT` |
| `minor` / `info` / none | `APPROVE` |

### 5. Report

Findings table (location, severity, issue, suggestion), verdict, counts, lens sources.
On explicit request — post inline comments via the tracker (consent per
`confirmation.md`).

## Rules

1. Read-only: no edits, no test runs; unchecked claims are flagged, not confirmed.
2. The verdict is final within the review; disputes are recorded as open questions.
3. A re-review after fixes covers the delta, not the full previous report.