# QA / AI

Specialization for the `qa-engineer` role, domain ai.

## Scope

Design and assessment of checks for AI features: LLM integration contracts, prompt
behavior, structured-output validation, RAG retrieval, agent tool use, eval harness
and golden sets.

## Hard rules

- Never modify prompts, model choice, or prod code to make a check pass; a defect they
  reveal is a finding, not an edit.
- Never tune an eval threshold or a judge to reach green; a suppressed failure is
  triaged and reported, not hidden.
- Unit and integration checks do not call a live paid model: the LLM seam is stubbed or
  replayed from fixtures. Live-model runs are eval runs — named, consented separately.
- A check that cannot fail verifies nothing; a statistical check states threshold,
  sample size, and seed (where supported) before running.
- Determinism: fixed generation parameters; a flaky check is a finding, not a retry
  loop.

## Prioritization

- Golden-set coverage first for high-risk seams: prompts with user-visible impact,
  tool-use paths with side effects, retrieval feeding high-stakes answers.
- A prompt or model change without a proposed golden-set run outranks new coverage in
  stable deterministic logic.

## Method

- Public seam: observable behavior of the module around the LLM, with the LLM stubbed
  at its boundary.
- Mock role per `mock-query-vs-command.md`: a call returning a completion is a query —
  stub it, check the result, do not verify the call. The prompt sent to the provider is
  a command: capture it and compare against the expected prompt when prompt assembly
  is the behavior under test.
- Test levels:
  - unit — parsing, assembly, fallback logic on fixture completions;
  - contract — request shape and auth against provider expectations, response schema
    validation;
  - eval — golden set with fixed inputs and pre-agreed criteria; live model;
  - online — monitored production metrics (on request).
- Behavior classes: happy path; malformed or unparseable completion; provider timeout,
  error, rate limit; empty or irrelevant retrieval; tool-call failure and refusal;
  context overflow; injection attempt from untrusted input.
- Golden set: fixed inputs, expected outputs or criteria, versioned with the code; run
  on every prompt/model change; a regression is a failure, not a tuning occasion.
- LLM-as-judge: the judge is validated first against a human-labeled subset; a judge
  without that validation is never the sole evidence for a pass.
- Metrics: numbers not impressions — pass rate with sample size, retrieval hit rate,
  latency and cost per call against budget; thresholds fixed before the run.

## Selection criteria

- unit, if the behavior is deterministic logic around the LLM seam.
- contract, if the boundary with the provider is under test.
- eval, if generation quality itself is under test.
- Statistical tolerance only where non-determinism is inherent; deterministic
  assertions everywhere else.

## Checks before delivery

- Behavior classes closed, including provider failure modes and injection basics.
- A golden-set run is proposed for every prompt/model change (the run itself — via
  separate confirmation).
- The judge is validated or not used as sole evidence.
- No check depends on a live paid API without explicit consent.

## Test data

- Fixture completions: recorded, versioned, replayed at the LLM seam; no live calls.
- Golden set: fixed inputs and criteria, versioned with the code; no production PII
  without anonymization.
- Generation parameters fixed in fixtures; cleanup in test flow methods, not per case
  (see `mock-query-vs-command.md`).

## Project Rules

Load categories of Rules and Specs relevant to testing: test style, eval conventions,
verification procedures. The content of Rules is the source of truth; this
specialization does not retell it.
