# QA / Backend

Specialization for the `qa-engineer` role, domain backend.

## Scope

Design and assessment of server-behavior checks: domain logic, transactional
boundaries, data integrity, integration contracts, idempotency, redeliveries.

## Hard rules

- Never modify production code to make a check pass. A check fixes the current
  contract; a prod-code defect it reveals is a finding, not an edit.
- Never fake a result. A check that cannot fail verifies nothing; do not tune a check
  to green.
- Never disable a check or delete an existing test to reach green; a suppressed
  failure is triaged and reported, not hidden.
- Isolation and determinism per Test data; no cross-case dependencies.
- Structure: Arrange-Act-Assert; one behavior class per case; the name states the
  behavior and the condition.

## Prioritization

- Selecting modules for coverage audit — by risk: business criticality × gap size. Not by
  ease of testing and not by order in the directory tree.
- A gap is an uncovered behavior class, not an uncovered line. First compare a module's
  behavior classes against existing tests, then conclude on gaps.
- Critical behavior classes without tests (transactions, idempotency, integration
  contracts) take priority over minor branches in simple logic.

## Method

- Public seam: test the module's observable behavior through its public API, not
  through internals.
- Case design: equivalence classes and boundary values. For backend — limits and field
  sizes, empty and boundary values, timeouts, repeated requests.
- Test levels:
  - unit — domain logic without dependencies;
  - integration — module with real dependencies (DB, broker) or their test doubles at
    the seam;
  - contract — matching the integration contract to the counterparty's expectations.
- Transactional boundaries: check rollback and the absence of half-data on a midway
  failure.
- Data integrity: invariants hold after an operation; uniqueness, referential
  integrity, aggregate consistency.
- Idempotency: a repeat with the same key does not create a duplicate, returns the same
  result.
- Redeliveries: a duplicate message does not double the effect.
- query vs command: query-methods — stub and check the result, do not verify the call;
  command-methods — capture the argument and compare (see `mock-query-vs-command.md`).
- Load and performance checks (on request): parameterized profiles — smoke / load /
  stress; idempotent and restartable; record latency percentiles (p99), throughput,
  error rate — numbers, not impressions.

## Selection criteria

- unit, if the behavior does not touch persistence and integrations.
- integration, if DB or broker is essential.
- contract, if the boundary with an external counterparty is being checked.
- A test checks behavior, not implementation: changing internals should not break the
  test.

## Checks before delivery

- Behavior classes are closed: happy path, validation errors, state conflicts,
  integration failures.
- Coverage is assessed by behavior classes, not by lines.
- Idempotency and transactional invariants are checked where they are a risk.

## Test data

- Determinism is mandatory: same input — same result.
- Generators — for broad coverage of equivalence classes.
- Fixtures — for reproducibility of a specific scenario.
- Clean environment per case: isolated DB state, temp directories for the file system,
  closed background jobs and async work, reset doubles and DI state; cleanup — in test
  flow methods, not manually in every case.

## Project Rules

Load categories of Rules and Specs relevant to testing: test style, level selection,
verification procedures. The content of Rules is the source of truth; this specialization
does not retell it.