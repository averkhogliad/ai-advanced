# Workflow Index

Single source of workflow identifiers and files. Validate a workflow identifier against
this table before reading a workflow file.

| Workflow | File | Status |
|---|---|---|
| `dev-loop` | `dev-loop.md` | implemented |
| `batch-loop` | `batch-loop.md` | implemented |
| `code-review` | `review.md` | implemented |
| `bugfix` | `bugfix.md` | implemented |
| `security-review` | `security-review.md` | implemented |
| `feature` | `feature.md` | implemented |
| `statement-prep` | `statement-prep.md` | implemented |

## Rules

- Do not read a workflow file that is not listed here.
- When a new workflow is added, add a row and create the file.
- A workflow describes a process type; it is not bound to one professional role.

## Invocation

`dev-loop` is the cycle algorithm of this Skill: it runs per `../SKILL.md`, section 4,
and is not invoked directly. `batch-loop` — the outer loop over a queue of changes —
runs per `../SKILL.md`, section 4, after `/dev-loop batch` (`../commands/batch.md`),
and is not invoked directly either. The other workflows of this index are session process
workflows, outside the Loop (`../SKILL.md`, section 4.4): a user request in natural
language ("code review of X", "bugfix: Y", "security audit of the project",
"implement feature Z", "prepare a statement for X") names the workflow; resolve its id
against this table and follow the
resolved file. No harness registration and no `/`-commands: the request text
carries the workflow and its argument; loading — `../SKILL.md`, section 4.4.