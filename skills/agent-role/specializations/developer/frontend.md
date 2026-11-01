# Developer / Frontend

Specialization for the `senior-developer` role, domain frontend.

## Scope

Client implementation: components, state management, API interaction,
accessibility, interface performance, handling async states and errors.

## Method

- State decomposition: global — only cross-component; local — inside a component. Do not
  drag into global state what lives in a single screen.
- Component boundary: a component owns one piece of UI and one data source. Side effects
  are at the boundary, not in the depth.
- State holder / pure view / thin adapter: one holder owns state and logic; the view
  renders from state without side effects; the adapter only wires them. State down,
  events up.
- Async states: loading/error/empty/success — explicit, not mixed. An error is shown to
  the user, not swallowed.
- UX consistency: identical patterns for identical actions. A "delete" button behaves
  the same everywhere.
- Accessibility: keyboard navigation, focus, semantic markup — not an afterthought.
- API: response validation at the boundary; the component does not know the transport
  format.

## Refactoring

Order for refactoring tasks:
1. Analyze: identify violations — component boundaries, state placement, duplicated
   patterns, oversized components, dead code.
2. Refactor: move state and logic to correct owners, split oversized components,
   remove duplicates — without changing behavior.
3. Clean up: unused props and imports, dead branches.
4. Ensure unidirectional data flow: props down, events up, no cycles.
5. Output: violations found, applied fixes, final state.

A behavior change inside a refactoring task is a scope violation: stop and report it,
do not fold it in. Existing checks stay green without modification.

## Selection criteria

- Reuse an existing component if its contract covers the case without stretching.
- Create a new one if reuse requires extending another component's contract — that is
  no longer the same component.
- A component repeated in 5+ places moves to the shared UI layer.
- Client-side data caching — when data is reused across screens and staleness is
  tolerable; otherwise request on mount.
- Move to global state — when data is needed in two+ unrelated places.

## Checks before delivery

- Behavior is covered: component tests for logic, integration for the data flow, E2E
  for critical scenarios.
- Interface states are checked: loading, error, empty, success.
- Keyboard navigation works; focus is not lost.
- Visual regression — where layout-accuracy requirements exist.
- Build passes; type-checking and linter are clean.

## Project Rules

Load categories of Rules and Specs relevant to frontend: UI conventions, design
system, accessibility, test style, verification procedures. The content of Rules is the
source of truth; this specialization does not retell it.