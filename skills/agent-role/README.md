# agent-role Skill

Selection and initialization of professional agent roles: `system-analyst`,
`software-architect`, `senior-developer`, `qa-engineer`, with backend/frontend
specializations.

## Structure

| Path | Purpose |
|---|---|
| `SKILL.md` | Skill entry: role resolution, initialization, boundaries, indices |
| `role-routing.md` | Session rule: routing by end goal, competence vocabulary, loading procedure, precondition. Installed into the harness instruction mechanism (see below) |
| `roles/`, `specializations/` | Role files and domain specializations; `roles/index.md` and `specializations/index.md` are the single sources of mappings |
| `command.md` | `/agent-role <role> [specialization] <task>` command instructions |
| `install-rule.ps1` | Rule installation per harness |

## Session rule

`role-routing.md` must reach every session, including subagent sessions of process
skills (workflows, managed execution loops). It owns all concrete bindings: activity →
(role, domain), the competence vocabulary, and the specialization precondition.

Install (from this directory):

    pwsh install-rule.ps1                       # opencode, global (verify deployment + config entry)
    pwsh install-rule.ps1 -Scope project        # opencode, project: copy into <cwd>/rules/
    pwsh install-rule.ps1 -Harness claude -Scope global   # marked block in ~/.claude/CLAUDE.md

For opencode global, the rule is delivered with the deployed skill copy
(`~/.agents/skills/agent-role/role-routing.md`) and loaded through the `instructions`
config entry pointing at that path.

## Decoupling

This Skill contains no references to process skills; process documents reference
competences only, and the rule binds them. Verify with `scripts/check-decoupling.ps1`
(from the repository root).
