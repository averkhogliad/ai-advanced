# Role router (session delivery)

Optional router delivery of the `agent-role` package: add this file's path to the
harness instruction mechanism (the standing instruction source the harness reads
in every session) and every request is routed through the Skill automatically.
Install notes and per-harness examples: `README.md` of this Skill.

## Instruction

On every user request, before any substantive work, load the `agent-role` Skill
(skill tool, id `agent-role`) and follow its routing for that request: the Skill
resolves the active `(role, domain)` pair — or decides that no professional role
applies (ordinary questions) — and applies its own loading procedure. Subagent
sessions route the same way.

Stability: the Skill owns the routing criteria, the role and domain vocabulary,
and the loading procedure, and changes them in its own updates. This delivery
carries no copies of them and does not change with them.
