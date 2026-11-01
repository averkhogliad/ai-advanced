# Agent Role command instructions

The invoking command provides the requested role, an optional specialization, and the
task.

Format: `/agent-role <role> [specialization] <task>`

## Argument parsing

1. The first whitespace-delimited token is the requested role. Validate it against
   `roles/index.md` (relative to this file). If it is missing or absent from the
   index, ask the user to select one of the roles listed there. Do not choose a role
   arbitrarily.
2. If the role requires specialization (the index column "Specialization" is `yes`),
   the second token is the specialization domain and must be one of the domains
   listed for that role. Resolve the pair (role, domain) through
   `specializations/index.md` to the specialization file. If the second token is
   missing or not a valid domain, ask the user for the specialization and do not
   start substantive work.
3. If the role does not require specialization, the second token is the start of the
   task and is not interpreted as a specialization.
4. The remaining text after the consumed tokens describes the task. If no task text
   remains, ask the user for a task.
5. If all arguments are empty, ask the user for a role (and a specialization if the
   role requires one) and a task.

## Loading

- Load the `agent-role` Skill using the available Skill-loading mechanism (the
  `skill` tool with name `agent-role`) before substantive work.
- The role identifier and the specialization domain are already selected by the
  command. Treat them as active; do not run role or specialization selection again
  after loading the Skill.
- Read the resolved role file and, if applicable, the resolved specialization file
  with the `read` tool. Do not read other role or specialization files.

## Execution

- Follow the role initialization sequence and all applicable project instructions
  defined in the `agent-role` Skill.
- Apply only the selected role's instructions and the resolved specialization's
  domain method.
- Do not invoke or switch to another role; return the result to the user or
  orchestrator.
- Do not start substantive work until the role (and, where required, the
  specialization) has been resolved.