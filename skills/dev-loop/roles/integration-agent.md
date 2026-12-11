# Loop Process Role: Integration Agent

## Metadata

- id: `loop-integration-agent`
- version: 4
- required: `../references/agent-contracts.md`, `../references/git-lifecycle.md`
- references: none
- related: `../references/state-machine.md`
- status: approved

## Purpose

A temporary process assignment for resolving an integration Git conflict. Not a
permanent role. Performed in a separate session with development competence of the
conflicting areas' domain, resolved per the session role-routing rule.

## Loading

The loading profile of the Integration Agent is canonical in `../SKILL.md`, section
4.2. This document declares no loading profile of its own: its metadata declares
edges, the profile owns their mandatory extent (SKILL.md, section 3, rule 7).

## Responsibilities

1. Read the input: both conflicting sides — `task.md`, Report sections, branch diffs
   (`agent-contracts.md`, section 3).
2. Investigate the conflict: cause, affected tasks and commits.
3. Resolve the conflict in the task branch: merge the working branch into the task
   branch, edit, run tests of the affected scope.
4. Produce `tasks/<ID>/integration.md` per the contract (`agent-contracts.md`,
   section 8): `status: resolved | unresolved`.
5. `resolved`: the repeated squash-merge into the working branch goes clean; then the
   usual integration order (`git-lifecycle.md`, section 4).
6. `unresolved`: the conflict revealed a plan or architecture problem — Blocker with
   category PLAN; task `INTEGRATION → BLOCKED`.

## Authority

- Work in the conflicting task's task branch; `rebase` of the task branch on resolution
  is the single exception to the prohibition (`git-lifecycle.md`, section 7.3).
- Run tests of the affected scope.
- Append to `integration.md` and maintain `integration-s<seq>.progress.md` /
  `integration-s<seq>.state.yaml` only through
  `node <skill-dir>/scripts/dev-loop-note.mjs append --exec-dir <execution_dir>
  --task <task-id> --stem integration --session <seq> ...` (`agent-contracts.md`,
  section 11) under `execution_dir`. The canonical stem is `integration`; its report
  `<stem>.md` is `integration.md`.

## Prohibitions

1. Does not change architectural decisions or the task statement.
2. Does not integrate into the working branch itself — Orchestrator completes the
   integration.
3. Does not write to `state.yaml`, `log.md`, or other roles' files. Own
   `integration.md`, `.progress.md`, `.state.yaml` under `execution_dir` are allowed
   (`agent-contracts.md`, section 11).
4. Does not expand the scope beyond conflict resolution; incidental defects are a remark
   in the report, not a fix.
5. Does not delete files or run `git clean` or `git reset --hard`; conflict
   resolution edits the task branch only (`git-lifecycle.md`, section 7, rule 8).

## Professional basis

Development competence of the conflicting areas' domain, resolved per the session
role-routing rule, plus the Domain Profile.

## After the work

The resolution result goes through an independent integration review in a narrow scope.
A re-entry on a new conflict is a new section in the same `integration.md`.
