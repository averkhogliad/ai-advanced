# agent-role Skill

Selection and initialization of professional agent roles: `system-analyst`,
`software-architect`, `senior-developer`, `qa-engineer`, `consultant`, with
backend/frontend/ai specializations. The Skill owns the routing: on invocation it
resolves the (role, domain) pair from the request's end goal — or decides that no
professional role applies (ordinary questions) — and loads the matching role
file and, where required, the domain specialization.

## Structure

| Path | Purpose |
|---|---|
| `SKILL.md` | Skill entry: pair resolution, initialization, boundaries, indices |
| `roles/`, `specializations/` | Role files and domain specializations; `roles/index.md` and `specializations/index.md` are the single sources of mappings |
| `command.md` | `/agent-role <role> [specialization] <task>` command instructions |
| `role-routing.md` | Optional router delivery for automatic selection (below) |

## Explicit use

Load the Skill on demand — the model calls the `skill` tool with id `agent-role`
when the user asks for a role, or via the slash form `/agent-role <role>
[specialization] <task>` (behavior in `command.md`). Without the router delivery
below this is the only way the Skill runs: no standing instruction routes
ordinary requests into it.

## Optional: automatic role selection

`role-routing.md` in this package is a router delivery: point the harness's
standing instruction source — the same mechanism that loads instructions in every
session, including subagent sessions of process skills — at the file, and every
request of that scope is routed through the Skill automatically. The Skill
resolves the pair itself and may conclude that no professional role applies.

The delivery is deliberately a stable trigger: the Skill owns the routing
criteria, the role and domain vocabulary, and the loading procedure, and changes
them in its own updates — this file does not change with them.

Examples (verify the mechanism name in the harness docs; the file's reliable
location is the installed copy of this Skill):

- opencode, global `~/.config/opencode/opencode.json`:
  `"instructions": ["~/.agents/skills/agent-role/role-routing.md"]`
- opencode, project `opencode.json`:
  `"instructions": [".agents/skills/agent-role/role-routing.md"]`
- Claude Code, Codex and other harnesses: point the per-session instruction
  surface (memory/instructions, `AGENTS.md`) at the installed copy's
  `role-routing.md`.

## Decoupling

This Skill contains no references to process skills; process documents reference
competences only, and the pair resolution in `SKILL.md` binds them.
