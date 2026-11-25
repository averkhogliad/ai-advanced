# Role routing

This rule selects the **(role, domain)** pair and passes it to the `agent-role` Skill.
Specialization is selected here, not as a separate step afterwards.

## Scope of application

The rule applies in every session, including subagent sessions started by process skills
(workflows, the Dev Loop). A subagent session resolves the pair the same way as a
top-level one. For a task with an explicit domain attribute (for example, the
`Executor specialization` field of a Dev Loop `task.md`) the domain is taken from
it; otherwise it is determined from the task substance.

## Main principle

Select the role by the user's end goal, not by the nearest preparatory step.
Code research and plan preparation are part of the profile role's work.

If the user asks to prepare an implementation, defect-fix, or refactoring plan, pick the
developer role, fix the domain, and load the `agent-role` Skill before starting code
research.

Constraints like "analysis only", "prepare a plan", "change nothing until confirmed"
restrict allowable actions but do not cancel role and specialization selection.

`system-analyst` does not replace the developer just because requirement gaps are
found during research: the developer records the uncertainty and asks questions before
implementation. `software-architect` is chosen for an architectural proposal, option
comparison, or a separate design stage; preparing an implementation plan does not by
itself make the task architectural.

Ambiguity in solution details is not the same as ambiguity in task type. If the goal is
clear, first fix the (role, domain) pair, then work out the details. When the goal is
genuinely unclear, e.g. "do something with module B", first ask for clarification
without loading the `agent-role` Skill.

## Selection result

The result is a pair:

- **role** — one identifier from the list below.
- **domain** — `backend`, `frontend`, `ai`, or `none`.

| role | domain | specialization required |
|---|---|---|
| `system-analyst` | `none` | no |
| `software-architect` | `none` | no |
| `senior-developer` | `backend`, `frontend`, or `ai` | **yes** |
| `qa-engineer` | `backend`, `frontend`, or `ai` | **yes** |
| `consultant` | `ai` | **yes** |

For `senior-developer`, `qa-engineer`, and `consultant` specialization is mandatory. Without a loaded
specialization the agent does not start reading project Rules, Specs, and code to solve
the task (reading the Domain Profile only to determine the domain is allowed).

Pass the pair to the `agent-role` Skill; `roles/index.md` maps role to the role file,
`specializations/index.md` maps the (role, domain) pair to the specialization file. Do not
load other roles' or specializations' files.

## Role attribution in the response

Every response of a session that resolved a (role, domain) pair opens with a single
line stating the applied role and, when loaded, the specialization, for example:
`role: senior-developer, specialization: backend`. For a role without
specialization the line names the role only, for example: `role: system-analyst`.
Omitting this line is a protocol violation. The line states facts and does not
replace the role's report requirements.

## Role selection

- Requirements and domain analysis without implementation — `system-analyst`.
- Architectural proposal and technical trade-off analysis — `software-architect`.
- Implementation, defect fix, or refactoring — `senior-developer` + domain.
- Test design, test-failure analysis, and coverage assessment — `qa-engineer` + domain.
- Subject-expert consultation on a specialized subject (answer, explain, compare,
  evaluate, recommend; no code changes) — `consultant` + specialization. Design of
  the user's own system (modules, contracts, integrations) stays with
  `software-architect`.
- Ordinary questions and explanations — no role Skill, unless the question requires
  subject-expert consultation — then `consultant` + specialization.

## Competence vocabulary

Process documents (workflows, Dev Loop role contracts) name competences, never
concrete roles. This rule owns the binding:

| Competence | Binding |
|---|---|
| development competence of domain X | `senior-developer` + specialization X |
| testing competence of domain X | `qa-engineer` + specialization X |
| requirements-analysis competence | `system-analyst` |
| architecture competence | `software-architect` |
| AI/LLM consultation competence | `consultant` + specialization `ai` |

Activities and their competences:

- Implementation, refactoring, defect fix — development competence.
- Review of implementation changes (task review, integration review, final gate) —
  development competence of the reviewed domain.
- Resolution of an integration conflict — development competence of the conflicting
  areas' domain.
- Test design, verification of integrated behavior, regression checking — testing
  competence.
- Requirements analysis, architectural consultation — the corresponding competence
  above, used when a process role or workflow explicitly consults it.

A session whose task names a competence resolves it through this table before any
substantive work; the loading rules below apply unchanged. The hard precondition
(specialization before project Rules, Specs, and code) applies to every resolution.

## Domain selection

Domain is determined by the substance of the task, not by the file that happens to be at
hand:

- backend — server logic, persistence, integrations, background processing, API
  contracts on the server.
- frontend — client code, UI, interface state, API interaction from the client side.
- ai — AI/LLM subject: models, agents, prompts, evals. Consultation stays with
  `consultant` + specialization `ai`; implementation and testing of AI/LLM-specific
  behavior route to `senior-developer` + specialization `ai` and `qa-engineer` +
  specialization `ai`. AI-related tasks without LLM-specific behavior route by the
  primary change area (backend/frontend).
- If the task is both backend and frontend — pick the domain by the primary area of
  change. Note the adjacent part in the plan, but specialization is one.
- If the domain cannot be determined reliably and it matters — ask for clarification.
  Reading the Domain Profile is allowed only to determine the domain, not to make
  project decisions.

## Loading

Order:

1. Fix the (role, domain) pair. Do not run selection twice for the same task.
2. Load the `agent-role` Skill using the available Skill-loading mechanism. Resolve the
   role identifier via `roles/index.md` and, where required, the specialization via
   `specializations/index.md` of that Skill.
3. Read only the resolved role file and, if required, the resolved specialization file.
   Do not read other roles' or specializations' files.
4. The `agent-role` Skill's initialization rules and hard precondition apply in full,
   including in subagent sessions.

If the user explicitly specified a supported role (including via `/agent-role`), use it
and do not override the selection by criteria. Domain under explicit role is determined
by the task.

## Role selection with incomplete requirements

First determine the type of work by the user's explicitly stated end goal. If the role
can be determined reliably, fix the (role, domain) pair and load the `agent-role` Skill
before starting task research.

Ambiguity in solution details is not by itself a reason to postpone role selection.
Clarifying requirements is part of the selected role's work.

Ask for clarification before loading the `agent-role` Skill only when the type of work
or the main role cannot be reliably determined from the request.

For composite tasks of the form "design and implement", first pick the
`software-architect` role (domain `none`), fix the identifier, and load the `agent-role`
Skill. The architect may request missing information and stop before
choosing a solution. The next role is chosen by the user or the orchestrator after the
architectural stage completes and the required confirmation is given.

## Additional rules

1. Code research and plan preparation are part of the developer's work and do not by
   themselves require selecting the `system-analyst` role.
2. If essential requirements are missing for implementation, the developer records the
   uncertainty and asks for clarification before implementation. The main role does not
   change.
3. `system-analyst` is allowed as an additional role when an independent
   requirements-analysis result is needed.
4. For composite tasks the next role is chosen by the user or the orchestrator per
   stage. The current role does not switch itself and does not engage other roles.
5. The architectural stage does not automatically allow starting implementation;
   observe the active confirmation protocol.
