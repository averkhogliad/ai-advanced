# Specialization index

Single source of (role, domain) mappings. Resolve the pair here before reading a
specialization file.

| Role | Domain | Instruction file |
|---|---|---|
| `senior-developer` | backend | `developer/backend.md` |
| `senior-developer` | frontend | `developer/frontend.md` |
| `senior-developer` | ai | `developer/ai.md` |
| `qa-engineer` | backend | `qa/backend.md` |
| `qa-engineer` | frontend | `qa/frontend.md` |
| `qa-engineer` | ai | `qa/ai.md` |
| `consultant` | ai | `consultant/ai.md` |

## Rules for this index

- Do not read a specialization file that is not listed here.
- If the pair is missing, stop and ask the user instead of substituting another row.
- When a new role or domain appears, add a row here and create the corresponding file.