# Agent Role command instructions

The invoking command provides the requested role and task.

Interpret the first whitespace-delimited token as the requested role. The remaining text describes the task. If the arguments are empty, ask the user for a role and a task.

Read the role index at `C:\Users\avver\.agents\skills\agent-role\roles\index.md` (or `roles/index.md` relative to this file) and validate the first token against it. The index is the single source of supported role identifiers and their instruction files. If the role identifier is missing or absent from the index, ask the user to select one of the roles listed there. Do not choose a role arbitrarily.

Load the `agent-role` Skill using the available Skill-loading mechanism (the `skill` tool with name `agent-role`) before substantive work.

The first-token role identifier is already the selected role. Treat it as the active role; do not run role selection again after loading the Skill.

Follow the role initialization sequence and all applicable project instructions defined in the `agent-role` Skill. Apply only the selected role's specific instructions. Do not invoke or switch to another role; return the result to the user or orchestrator.

Do not start substantive work until the role has been resolved.
