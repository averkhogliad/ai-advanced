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
skills (workflows, the Dev Loop). It owns all concrete bindings: activity →
(role, domain), the competence vocabulary, and the specialization precondition.

For the session instruction delivery, `role-routing.md` is delivered with the
installed skill copy per harness and scope (the scope — project or global — is an
install-time choice of the consumer; the canonical consumer flow is the repository
root `README.md`):

- opencode: the `instructions` config entry points at the installed copy —
  `~/.agents/skills/agent-role/role-routing.md` (global install) or the project-local
  path (`.agents/skills/agent-role/role-routing.md`).
- Claude Code, Codex and other harnesses: the same pattern — an instruction surface
  the harness loads every session, pointing at the installed copy; the exact
  mechanism is per harness (Claude Code memory/instructions, Codex `AGENTS.md`) —
  verify the specific name against the harness docs before relying on it.

Without the delivery the Skill still loads (activation by description, indices), but
the session rule — competence vocabulary and the specialization precondition — does
not reach sessions, including subagent sessions of process skills.

## Decoupling

This Skill contains no references to process skills; process documents reference
competences only, and the rule binds them.
