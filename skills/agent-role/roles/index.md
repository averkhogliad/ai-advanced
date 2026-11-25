# Role index

Single source of role identifiers, their specialization requirement, valid domains,
and instruction files.

| Role | Specialization | Domains | Instruction file |
|---|---|---|---|
| `system-analyst` | no | — | `roles/system-analyst.md` |
| `software-architect` | no | — | `roles/software-architect.md` |
| `senior-developer` | yes | backend, frontend, ai | `roles/senior-developer.md` |
| `qa-engineer` | yes | backend, frontend, ai | `roles/qa-engineer.md` |
| `consultant` | yes | ai | `roles/consultant.md` |

## Rules for this index

- Validate the role identifier against this table before reading a role file.
- If a role requires specialization, the domain must be one of the listed domains.
- Do not read a role file that is not listed here.
- When a new role appears, add a row and create the corresponding file.