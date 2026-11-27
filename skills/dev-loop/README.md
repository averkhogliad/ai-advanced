# dev-loop Skill

Managed execution of a prepared task specification: readiness check, planning
(plan-only via `/dev-loop plan`, or straight to execution via `/dev-loop exec`),
parallel coders in isolated worktrees, independent review, staged squash-merge
integration, final quality gate, state persistence and recovery.

Professional competence is NOT owned by this Skill: every role contract names a
competence (development, testing, requirements-analysis, architecture) in the
vocabulary of the session role-routing rule, which resolves the (role, domain) pair
and enforces the specialization precondition in every session.

## Structure

| Path | Purpose |
|---|---|
| `SKILL.md` | Canonical loading policy, per-operation and per-role profiles |
| `workflows/` | Loop algorithm (`dev-loop.md`) and session process workflows — code review, bugfix, security review, feature (registry `index.md`) |
| `commands/` | Cycle commands: registry, shared rules, notification formats (`index.md`); behavior per file (`exec.md`, `plan.md`, `status.md`, `pause.md`, `resume.md`, `cancel.md`) |
| `providers/` | Planning provider registry and contracts: `builtin`, `openspec` (`tracker`, `custom` planned) |
| `roles/` | Loop process role contracts: Orchestrator, Planner, Coder, Reviewer, Integration Agent, Gate QA |
| `references/` | Canonical sources: state schema (WAL), state machine, agent contracts, git lifecycle |
| `scripts/` | Node process tooling: `watchdog.mjs` — cycle liveness ticker (+ `watchdog.smoke.mjs`); started by Orchestrator as a background process (`state-schema.md`, section 4a) |
| `harnesses/` | Command registration stubs per harness (`opencode/`, `claude/`); install and uninstall — `harnesses/README.md`; config example — `harnesses/config.example.yaml` |

## Project configuration

`<repo-root>/dev-loop/config.yaml` — settings of the project that runs the Loop:
the planning provider (`planning.provider`, default `builtin`), provider pins and
the openspec workflow schema (`providers.openspec.schema`, default `spec-driven`).
Canonical format: `references/state-schema.md`, section 3a; copyable example:
`harnesses/config.example.yaml`; provider resolution: `providers/index.md`, rule 3.
The file is absent → all settings take the defaults recorded in the Skill files.
The Skill directory carries portable process instructions; `dev-loop/config.yaml`
carries the settings of one project — the two do not mix.

## Install commands

Install and uninstall of the command stubs per harness: `harnesses/README.md`.
Command semantics stay canonical in the command files under `commands/`; the
invocation contract (bare command names work without registry stubs) is
`SKILL.md`, section 2.1.
