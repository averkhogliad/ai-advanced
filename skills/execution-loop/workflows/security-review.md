# Workflow: Security Review

## Metadata

- id: `security-review`
- name: Security Review
- purpose: audit the project for security defects and apply only user-selected, consented fixes
- version: 1
- scope: from an audit request to a fixed-and-verified report
- owner: the executing agent (session lead)
- participants: development competence (+ specialization) — scan, patch, verify
- related: the session role-routing rule (competence binding), global `confirmation.md`

## Preconditions

| # | Condition | On failure |
|---|---|---|
| 1 | Project accessible for read; dependency listing available | reject with the reason |
| 2 | Security checklist source known: project Rules or an industry catalog (e.g. OWASP) | ask the user; without a checklist the audit scope is undefined |

## Inputs

Checklist (catalog or project Rules); source code; configuration; dependency graph.

## Outputs

Findings report (read-only); after consent — applied fixes with verification evidence.

## Phases

### 1. Scan — three planes

| Plane | What is checked |
|---|---|
| source | input validation, auth and access control, injection, secrets in code, unsafe deserialization |
| configuration | env and configs, security headers, CORS, sensitive data in logs, exposed endpoints |
| dependencies | outdated versions, known vulnerabilities |

The checklist content comes from the chosen catalog; the workflow is catalog-agnostic.

### 2. Findings report — not applied

Per finding: exact location, severity, why it is vulnerable, catalog mapping, a
diff-style fix suggestion. Grouped by severity: critical / high / medium / low / info.
This phase is read-only: nothing is changed.

### 3. Selection

The user selects items to fix, by number. Items not selected stay recorded as open.

### 4. Patch preview

Patches for the selected items — still not applied. The user sees the exact changes.

### 5. Fix-apply gate

Explicit consent per `confirmation.md`. Without it — a report with findings and open
items: a managed exit.

### 6. Apply and verify

Apply the patches; run build and tests with evidence (command, exit code, verbatim
marker per the resolved development competence's verification method); re-check each fixed finding is gone.

### 7. Final report

Fixed items with verification evidence; open (not selected) items; residual risks.

## Rules

1. Report-only until explicit approval; never auto-apply.
2. Allowed fixes: hardening, validation, checks, config corrections, dependency
   updates. Not allowed: domain logic changes, data deletion, breaking configs.
3. No secrets in any report or patch.