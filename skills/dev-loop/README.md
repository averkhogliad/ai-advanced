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
| `workflows/dev-loop.md` | Process algorithm: STEP_01–STEP_10 |
| `commands/index.md` | `/dev-loop exec`, `/dev-loop status`, `/dev-loop pause`, `/dev-loop resume`, `/dev-loop cancel`, notification formats |
| `commands/plan.md` | `/dev-loop plan` — planning-only command, stops at status `PLANNED` |
| `providers/` | Planning provider registry and contracts: `builtin`, `openspec` (`tracker`, `custom` planned) |
| `roles/` | Process role contracts: Orchestrator, Planner, Coder, Reviewer, Integration Agent, QA |
| `references/` | Canonical sources: state schema (WAL), state machine, agent contracts, git lifecycle |
| `harnesses/` | Command registration stubs per harness (`opencode/`, `claude/`) |

## Project configuration

`<repo-root>/dev-loop/config.yaml` — settings of the project that runs the Loop:
the planning provider (`planning.provider`, default `builtin`), provider pins.
Format: `references/state-schema.md`, section 3a. The Skill directory carries
portable process instructions; `dev-loop/config.yaml` carries the settings of one
project — the two do not mix.

## Install commands

The install script is removed pending rework. Drop the stub folder for a target
into the harness registry (`.opencode/commands/` or `~/.config/opencode/commands/`
for opencode; `.claude/commands/` or `~/.claude/commands/` for claude) and replace
`{{SKILL_DIR}}` in each stub with the skill directory.

Command semantics stay canonical in `commands/index.md` and `commands/plan.md`; the
invocation contract is `SKILL.md`, section 2.1 (bare command names work without
registry stubs).
