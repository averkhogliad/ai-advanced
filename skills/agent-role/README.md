# agent-role Skill

Selection and initialization of professional agent roles: `system-analyst`,
`software-architect`, `senior-developer`, `qa-engineer`, `consultant`, with
backend/frontend/ai specializations.

## Structure

| Path | Purpose |
|---|---|
| `SKILL.md` | Skill entry: role resolution, initialization, boundaries, indices |
| `role-routing.md` | Session rule: routing by end goal, competence vocabulary, loading procedure, precondition. Installed into the harness instruction mechanism (see below) |
| `roles/`, `specializations/` | Role files and domain specializations; `roles/index.md` and `specializations/index.md` are the single sources of mappings |
| `command.md` | `/agent-role <role> [specialization] <task>` command instructions |

## Session rule

`role-routing.md` must reach every session, including subagent sessions of process
skills (workflows, managed execution loops). It owns all concrete bindings: activity →
(role, domain), the competence vocabulary, and the specialization precondition.

For opencode global, the rule is delivered with the deployed skill copy
(`~/.agents/skills/agent-role/role-routing.md`) and loaded through the `instructions`
config entry pointing at that path.

## Decoupling

This Skill contains no references to process skills; process documents reference
competences only, and the rule binds them.
