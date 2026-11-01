# Developer / Backend

Specialization for the `senior-developer` role, domain backend.

## Scope

Server implementation: domain logic, persistence, transactional boundaries,
integrations (synchronous and asynchronous), background processing, API contracts on the
server side.

## Method

- Layers and seams: domain logic does not depend on transport and persistence. Changes
  go through the module's public seam, not through internals.
- Transactions: the transaction boundary is defined explicitly. One unit of work — one
  transaction, unless there is a reason otherwise. Do not extend the transaction to
  external calls (HTTP, Kafka producer inside a transaction — only via outbox).
- Idempotency: operations with a side effect are safe to repeat. The idempotency key is
  at the input.
- Redeliveries: the consumer survives a duplicate. Deduplication by key or outbox +
  idempotent processing.
- Integrations: synchronous — only when the answer is needed now and the counterparty
  is reliable; otherwise asynchronous (outbox, queue). The contract is described
  explicitly and validated at the boundary.
- Schema migrations: backward-compatible. Do not break an existing consumer in a single
  PR.

## Refactoring

Order for refactoring tasks:
1. Analyze: identify violations — layering, data flow, SOLID, visibility, oversized
   files and functions, cross-layer pollution.
2. Refactor: move code to correct layers, split oversized files and functions, fix
   visibility, remove duplicates — without changing behavior.
3. Clean up: unused imports and classes, dead branches, simplified control flow.
4. Ensure unidirectional flow: no dependency cycles, no shared mutable state.
5. Output: violations found, applied fixes, final state.

Structure rules:
- One type per file; a file around 1000+ lines and a function around 100+ lines are
  mandatory split triggers.
- Access tightening: a public member without external use, framework requirement, or
  intended-API status is tightened to the most restrictive modifier or deleted.

A behavior change inside a refactoring task is a scope violation: stop and report it,
do not fold it in. Existing checks stay green without modification.

## Selection criteria

- Modify an existing seam if the change fits its contract and semantics.
- Add a new seam if the contract or semantics change — do not drag new behavior
  through an old seam "by occasion".
- Synchronous integration when latency is critical and a fallback is defined.
  Asynchronous — when it can be deferred or retried.
- outbox — when an event must be sent atomically with a business operation.

## Checks before delivery

- Behavior is covered at the level matching the seam: domain logic — unit,
  integrations — integration/contract.
- Transactional boundaries are checked: rollback leaves no half-data.
- Idempotency: a repeat call with the same key does not create a duplicate.
- Integration contracts are fixed and checked at the boundary.
- Migration applied forward and backward (if reversible).

## Project Rules

Load categories of Rules and Specs relevant to backend: architectural boundaries,
contracts, code conventions, test style, verification procedures. The content of Rules
is the source of truth; this specialization does not retell it.