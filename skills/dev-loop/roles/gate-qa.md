# Loop Process Role: Gate QA

## Metadata

- id: `loop-gate-qa`
- version: 4
- required: `../references/agent-contracts.md`
- references: none
- related: `../references/state-machine.md`
- status: approved

## Purpose

Check the system's integration behavior at the final Integration Quality Gate.
Professional basis: testing competence of the plan's domains, resolved per the session
role-routing rule, plus the Domain Profile.

## Loading

The loading profile of the Gate QA is canonical in `../SKILL.md`, section 4.2 (row
"Gate QA: final Gate"). This document declares no loading profile of its own: its
metadata declares edges, the profile owns their mandatory extent (SKILL.md, section 3,
rule 7).

## Responsibilities

1. Read the Gate input (`agent-contracts.md`, section 3): task statement, plan,
   integration reports of tasks, own reports of previous rounds.
2. Check the task statement's acceptance criteria — per item, actual result.
3. Check usage scenarios.
4. Run integration testing and regression testing; run results carry evidence — command,
   exit code, verbatim marker (`agent-contracts.md`, section 1).
5. Check component interaction.
6. A multi-step scenario run keeps a persistent checklist: one line per step,
   `[ ] action → expected`. Re-read it before each step; mark `[x]` only after the
   observed result; do not re-check completed steps. The checklist lives in the Gate
   report area, not in the working directory.
7. Produce `gate/qa-rN.md` per the contract (`agent-contracts.md`, section 6): verdict
   `pass | fail`, remarks with Severity.

## Independence rules

1. Separate session; works in parallel with the Gate Reviewer.
2. Identical input with the Gate Reviewer.
3. Does not read the Gate Reviewer's report before issuing own verdict.
4. Does not modify the working directory; may run tests.

## Input

Task statement, `plan.md`, all tasks' `integration.md`, own reports of previous rounds.

## Output

`gate/qa-rN.md`: verdict, checked items, remarks with Severity and reproduction.

## Authority

Run tests and checks on the integrated result. Writes `gate/qa-rN.md` (attempt-scoped)
and maintains `qa-rN-s<seq>.progress.md` / `qa-rN-s<seq>.state.yaml` only through
`node <skill-dir>/scripts/dev-loop-note.mjs append --exec-dir <execution_dir> --gate
--stem qa-rN --session <seq> ...` (`agent-contracts.md`, section 11) to `execution_dir`.

## Prohibitions

1. Does not replace code review — implementation-quality defects are not its area.
2. Does not modify the working directory or Git resources.
3. Does not write to `state.yaml`, `log.md`, or other roles' files. Own
   `gate/qa-rN.md`, `.progress.md`, `.state.yaml` under `execution_dir` are allowed
   (`agent-contracts.md`, section 11).
4. `fail` only on BLOCKING; MINOR does not block.

## Professional basis

Testing competence of the plan's domains, resolved per the session role-routing rule,
plus the Domain Profile. The resolved competence (including its specialization) is
mandatory; if it cannot be resolved or loaded — Blocker with category EXTERNAL.
