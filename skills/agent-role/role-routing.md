# Role routing

This rule selects the **(role, domain)** pair and passes it to the `agent-role` Skill.
Specialization is selected here, not as a separate step afterwards.

## Main principle

Select the role by the user's end goal, not by the nearest preparatory step.
Code research and plan preparation are part of the profile role's work.

If the user asks to prepare an implementation, defect-fix, or refactoring plan, pick the
developer role, fix the domain, and load the `agent-role` Skill before starting code
research.

Constraints like "analysis only", "prepare a plan", or "change nothing until confirmed"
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
- **domain** — `backend`, `frontend`, or `none`.

| role | domain | specialization required |
|---|---|---|
| `system-analyst` | `none` | no |
| `software-architect` | `none` | no |
| `senior-developer` | `backend` or `frontend` | **yes** |
| `qa-engineer` | `backend` or `frontend` | **yes** |

For `senior-developer` and `qa-engineer` specialization is mandatory. Without a loaded
specialization the agent does not start reading project Rules, Specs, and code to solve
the task (reading the Domain Profile only to determine the domain is allowed).

Pass the pair to the `agent-role` Skill; `roles/index.md` maps role to the role file,
`specializations/index.md` maps the (role, domain) pair to the specialization file. Do not
load other roles' or specializations' files.

## Role selection

- Requirements and domain analysis without implementation — `system-analyst`.
- Architectural proposal and technical trade-off analysis — `software-architect`.
- Implementation, defect fix, or refactoring — `senior-developer` + domain.
- Test design, test-failure analysis, and coverage assessment — `qa-engineer` + domain.
- Ordinary questions and explanations — no role Skill, unless a specialized role is
  required.

## Domain selection

Domain is determined by the substance of the task, not by the file that happens to be at
hand:

- backend — server logic, persistence, integrations, background processing, API
  contracts on the server.
- frontend — client code, UI, interface state, API interaction from the client side.
- If the task is both backend and frontend — pick the domain by the primary area of
  change. Note the adjacent part in the plan, but specialization is one.
- If the domain cannot be determined reliably and it matters — ask for clarification.
  Reading the Domain Profile is allowed only to determine the domain, not to make
  project decisions.

## Loading

The Skill-loading tool accepts only the Skill name. Role and domain identifiers are
passed through the task context or the `/agent-role` command.

Order:

1. Fix the (role, domain) pair.
2. Load the `agent-role` Skill; inside it the role is resolved via `roles/index.md`.
3. If specialization is required — read the specialization file via `read` by the path
   from `specializations/index.md`.
4. Do not repeat selection if the pair is already fixed.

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
`software-architect` role (domain `none`), fix the identifier, and load the
`agent-role` Skill. The architect may request missing information and stop before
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