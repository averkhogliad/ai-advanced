---
name: agent-role
description: >
  Select and execute a project role: system-analyst, software-architect,
  senior-developer, qa-engineer, consultant. Resolve the active (role, domain)
  pair per role-routing.md and load the matching specialization from
  specializations/index.md for senior-developer, qa-engineer, and consultant.
  Apply first on every request: before answering, load this Skill and route
  the request to its role — including simple and non-professional requests,
  where role-routing.md itself decides no role applies.
license: MIT
compatibility: harness-agnostic (role-routing.md delivery into harness instructions is per-harness, see README.md)
metadata:
  layer: global
---

# Agent Role Skill

## 1. Resolve the active role and specialization

The active pair **(role, domain)** is selected by `role-routing.md`, provided by the
`/agent-role` command, or specified explicitly by the user. If a pair is already
known, do not select it again. If the user explicitly specifies a supported role, use
it; resolve the domain from the task unless the user specified it.

Read `roles/index.md` to validate the role identifier and check whether specialization
is required. The index is the single source of role mappings and specialization
requirements. Do not infer file paths from identifiers.

If the role requires specialization:
1. Determine the domain (one of the role's domains in `roles/index.md`: backend,
   frontend, ai). Reading the Domain Profile solely to determine the domain is
   permitted; making project-specific decisions is not.
2. Read `specializations/index.md` and resolve the pair (role, domain) to a
   specialization file.
3. If the domain cannot be determined reliably and the choice materially affects the
   work, ask the user. Do not pick a neighboring specialization.

If the role does not require specialization (`system-analyst`, `software-architect`),
skip specialization resolution.

If no role is known:
1. Use `role-routing.md` if already loaded; otherwise read it from this Skill
   directory and apply it.
2. If the role still cannot be determined reliably and the choice materially affects
   the work, ask the user.

Do not run selection twice for the same task.

## 2. Initialize the role

Before substantive work:

1. Apply the output-style rule: answer briefly, concisely, and precisely.
2. Resolve the role identifier through `roles/index.md` (if not already read) and read
   only the corresponding role file with the `read` tool.
3. If the role requires specialization, read only the resolved specialization file
   with the `read` tool. Do not read other specialization files.
4. Read the applicable Domain Profile before making project-specific decisions.
5. Identify and apply the relevant Rules and Specs.
6. Follow any additional Skills required by the task.

Do not assume that mentioning a Skill is equivalent to loading it. Use the available
Skill-loading mechanism when required. Do not invent paths for Domain Profiles, Rules,
Specs, or additional Skills; follow the project's existing discovery and loading
conventions.

## 3. Hard precondition for specialization

For roles that require specialization (`senior-developer`, `qa-engineer`,
`consultant`), the specialization is a required input, not an optional hint.

If the specialization is not loaded:
- stop before reading any project Rules, Specs, or source code for the task;
- do not guess project conventions, stack, or commands;
- report which specialization is missing and ask the user to resolve it.

Continuing without the specialization is a protocol violation, even when the task
looks obvious.

Reading the Domain Profile only to determine the domain is allowed; using it to make
project-specific decisions before the specialization is loaded is not.

## 4. Preserve role boundaries

Apply the selected role's responsibilities, constraints, workflow, and output
requirements. The specialization supplies domain method for steps the role already
defines; it does not override role boundaries, the confirmation protocol, or reporting
requirements.

Do not invoke, load, or switch to another role. Do not manage subagents or orchestrate
other roles.

Return the result to the user or orchestrator. If the task appears to require another
role, state that in the result; do not perform the other role's work and do not hand
the task off yourself. The selected role determines the current stage of work, not
every future stage.

## 5. Role and specialization indices

- `roles/index.md` maps role identifiers to instruction files and records
  specialization requirements and valid domains. Reading it is mandatory before
  reading a role file.
- `specializations/index.md` maps (role, domain) pairs to specialization files.
  Reading it is mandatory before reading a specialization file.
- The Skill loader reports the base directory of this Skill. Resolve relative paths
  against it.

If a file cannot be read, report the failure. Do not substitute another role or
specialization and do not reconstruct instructions from memory.

## 6. Completion

Follow the selected role's existing completion and reporting requirements.

The report must state the active `role` and, where applicable, the loaded
`specialization`.

Do not claim that a Skill, Domain Profile, Rule, Spec, test, or other resource was
loaded or executed unless supported by available execution evidence.