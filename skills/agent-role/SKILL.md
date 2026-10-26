---
name: agent-role
description: >
  Select and execute one of the project roles: system-analyst, software-architect,
  senior-backend-developer, senior-frontend-developer, qa-engineer. Use when a task
  requires role-specific behavior.
license: MIT
compatibility: opencode
metadata:
  layer: global
---

# Agent Role Skill

## 1. Resolve the active role

The role is selected by the `role-routing.md` rule or specified explicitly by the user. If an identifier is already known, do not select the role again. If the user explicitly specifies a supported role, use it unless it conflicts with a higher-priority instruction.

Read `roles/index.md` to validate the identifier and resolve its instruction file. The index is the single source of role identifier mappings. Before reading any role instruction file, you MUST read `roles/index.md` and use its mapping. Do not infer the file path from the identifier or from the Skill file list. If the identifier is absent from the index, do not substitute another role and do not choose arbitrarily. Ask the user to select one of the roles listed in the index.

If no identifier is known:

1. Use `role-routing.md` if it is already loaded in the current context.
2. Otherwise read `role-routing.md` from this Skill directory and apply it.
3. If the role still cannot be determined reliably and the choice materially affects the work, ask the user to clarify.

Do not run the role-selection step twice for the same task.

## 2. Initialize the role

Before starting substantive work:

1. Follow the `caveman` Skill. It is activated by the global rule at session start; load it only if it is not already active.
2. Resolve the selected role identifier through `roles/index.md` (if not already read) and read only the corresponding instruction file. Use the `read` tool; do not rely on the index as the role instructions.
3. Read the applicable Domain Profile before making project-specific decisions.
4. Identify and apply the relevant Rules and Specs.
5. Follow any additional Skills required by the task.

Do not assume that mentioning a Skill is equivalent to loading it. Use the available Skill-loading mechanism when required.

Do not invent paths for Domain Profiles, Rules, Specs, or additional Skills. Follow the project's existing discovery and loading conventions.

## 3. Preserve role boundaries

Apply the selected role's responsibilities, constraints, workflow, and output requirements.

Do not invoke, load, or switch to another role. Do not manage subagents or orchestrate other roles.

Return the role's result to the user or orchestrator. The result is the role's deliverable: an answer, an artifact, completed work with a report, or another role-specific output. The user or orchestrator decides what to do next.

If the task appears to require another role, state that in the result. Do not perform the other role's work and do not hand the task off yourself.

The selected role determines the current stage of work, not every possible future stage.

## 4. Role index and instruction files

The single role index is `roles/index.md`. It maps role identifiers to instruction files; do not duplicate the mappings here. Reading the index is mandatory before reading the selected role file.

The Skill loader reports the base directory of this Skill. Resolve the relative paths against that base directory. On this machine the base directory is `C:\Users\avver\.agents\skills\agent-role`.

After the role is selected, read `roles/index.md` (if not already read), resolve the selected identifier, and use the `read` tool to read only the corresponding role instruction file. Do not read other role files. Do not treat the index as role instructions.

After reading the role file, follow its instructions. If the file cannot be read, report the failure and do not substitute another role or reconstruct its instructions from memory.

## 5. Completion

Follow the selected role's existing completion and reporting requirements.

Do not claim that a Skill, Domain Profile, Rule, Spec, test, or other resource was loaded or executed unless this is supported by the available execution evidence.
