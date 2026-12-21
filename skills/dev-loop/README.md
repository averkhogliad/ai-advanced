# dev-loop Skill

Managed execution of a prepared task specification: readiness check, planning
(plan-only via `/dev-loop plan`, or straight to execution via `/dev-loop exec`),
parallel coders in isolated worktrees, independent review, staged squash-merge
integration, final quality gate, state persistence and recovery. The batch outer loop
(`/dev-loop batch`) executes a queue of changes as sequential cycles, each integrated
into the base branch before the next starts; the backlog for the builtin provider
lives in `dev-loop/backlog.yaml`. Integration into the base branch is configurable:
`squash` (default), `merge-no-ff`, `pr`, `noop` (`integration.strategy` in
`dev-loop/config.yaml`).

Professional competence is NOT owned by this Skill: every role contract names a
competence (development, testing, requirements-analysis, architecture) in the
vocabulary of the session role-routing rule, which resolves the (role, domain) pair
and enforces the specialization precondition in every session.

## Structure

| Path | Purpose |
|---|---|
| `SKILL.md` | Canonical loading policy, per-operation and per-role profiles |
| `workflows/` | Loop algorithms (`dev-loop.md` — cycle, `batch-loop.md` — batch outer loop) and session process workflows — code review, bugfix, security review, feature, statement preparation (registry `index.md`) |
| `commands/` | Cycle commands: registry, shared rules, notification formats (`index.md`); behavior per file (`exec.md`, `plan.md`, `batch.md`, `status.md`, `pause.md`, `resume.md`, `cancel.md`) |
| `providers/` | Planning provider registry and contracts: `builtin`, `openspec` (`tracker`, `custom` planned) |
| `roles/` | Loop process role contracts: Orchestrator, Planner, Coder, Reviewer, Integration Agent, Gate QA |
| `references/` | Canonical sources: state schema (WAL), state machine, agent contracts, git lifecycle, batch schema (backlog, queue, batch state), config defaults and config example |
| `scripts/` | Node process tooling: `watchdog.mjs` — cycle liveness ticker (+ `watchdog.smoke.mjs`); started by Orchestrator as a tracked background process (`state-schema.md`, section 4a; capability requirements — `references/agent-contracts.md`, section 14). `utc-now.mjs` — canonical UTC stamp for the Timestamp protocol: prints one `YYYY-MM-DDTHH:mm:ssZ` line (`state-schema.md`, section 4). `dev-loop-fs.mjs` — guard script for worktrees, branches, the cycle structure and the staged reset; the agent calls it with identifiers only (`git-lifecycle.md`, section 2a) |
| `harnesses/` | Command registration stubs per harness (`opencode/`, `claude/`); install and uninstall — `harnesses/README.md`; config example — `references/config.example.yaml`. Execution-model adaptation (child sessions, completion delivery, wait primitives) is defined by capability requirements (`references/agent-contracts.md`, section 14); per-harness execution adapters are planned, not implemented |

## Project configuration

`<repo-root>/dev-loop/config.yaml` — settings of the project that runs the Loop:
the planning provider (`planning.provider`, default `builtin`), provider pins and
the openspec workflow schema (`providers.openspec.schema`, default `spec-driven`),
the base-branch integration strategy (`integration.strategy`, default `squash`;
`integration.remote` for `pr`), the batch failure policy (`batch.on_item_failure`,
default `continue`), and the Git naming templates (`git.branches`, `git.commit`;
defaults reproduce the built-in formats). The builtin backlog for the batch auto
source: `dev-loop/backlog.yaml` (`references/batch-schema.md`, section 1).
Canonical format: `references/state-schema.md`, section 3a; canonical defaults:
`references/config.defaults.yaml`; copyable example:
`references/config.example.yaml`; provider resolution: `providers/index.md`, rule 3.
The file is absent, or a key is absent → the default of that key recorded in
`references/config.defaults.yaml`.
The Skill directory carries portable process instructions; `dev-loop/config.yaml`
carries the settings of one project — the two do not mix.

## Install commands

Distribution and update — via the `skills` CLI from the repository carrying this
Skill; the canonical consumer flow (both scopes, update, CI restore) is the
repository root `README.md`. Install and uninstall of the command registration
stubs per harness: `harnesses/README.md` — the CLI installs the Skill but creates no
records in harness command registries, so the stub copy is the registration step.
Command semantics stay canonical in the command files under `commands/`; the
invocation contract (bare command names work without registry stubs) is
`SKILL.md`, section 2.1. Update the Skill between cycles, never inside an active
one: the `RUNNING`-state and the loaded instructions must match versions.
