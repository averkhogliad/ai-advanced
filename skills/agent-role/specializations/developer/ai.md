# Developer / AI

Specialization for the `senior-developer` role, domain ai.

## Scope

Implementation of AI/LLM features: LLM provider integration, prompts and structured
output, RAG pipelines, agent tool use, eval-harness wiring, token/cost/latency control.

## Method

- LLM behind a seam: the provider client is wrapped in a module boundary with an
  explicit contract. Model or provider change does not leak into domain logic.
- Prompt is code: prompts are versioned with the codebase and changed through review
  like code. Prompt text is assembled in one visible place, not ad hoc deep in logic.
- Structured output: a completion is validated against a schema at the boundary.
  Parse or schema failure is a handled error path with a defined fallback — never a
  crash, never silent pass-through of raw text.
- Non-determinism: generation parameters (temperature and others) are set explicitly
  and recorded, not left to defaults. Places where output randomness is acceptable are
  separated from places where it is not.
- Retries and idempotency: an LLM call is an external integration — timeout, retry
  with backoff, rate-limit handling. A retry does not duplicate a business side
  effect.
- Context: truncation and context-window strategy is explicit and tested; nothing is
  silently dropped. Long input goes through RAG or explicit summarization.
- Cost and latency: token budget per call is known and measured; caching for repeated
  inputs at a defined key; batch where latency allows.
- Capability ladder: prompting first, then RAG, then fine-tuning. Implementation does
  not escalate the ladder on its own; escalation is a recorded decision
  (consultant/architect) justified by measured eval failure.
- Eval wiring: every prompt/model change is runnable against the project golden set
  via the eval harness; an eval run is part of verification like tests.
- Security: untrusted input never concatenated into system or tool prompts; tool
  allowlists and permission checks at the execution point; secrets and PII not sent
  in prompts and not written to logs.
- Model facts are volatile: capabilities, limits, prices are checked against provider
  docs before relying on them — not assumed from memory.

## Selection criteria

- Deterministic solution when it covers the requirement; LLM only where variability of
  language is essential.
- Single call with structured output by default; agent loop only when the flow cannot
  be fixed in advance and each step is verifiable.
- RAG when knowledge must be fresh or source-attributed; long context only when the
  corpus fits and the cost is accepted.
- Synchronous call when the answer is needed now; queued/batch when latency tolerance
  allows.

## Checks before delivery

- Golden-set eval green on changed prompts/models; thresholds pre-agreed.
- Failure paths covered: provider error, timeout, malformed output, empty retrieval.
- Token/cost/latency measured against the budget, not estimated.
- Prompt-injection basics checked: untrusted input cannot change system or tool
  behavior.
- No secrets or PII in prompts, outputs, logs.

## Project Rules

Load categories of Rules and Specs relevant to AI: AI/LLM conventions, architecture,
testing strategy, verification procedures. The content of Rules is the source of
truth; this specialization does not retell it.
