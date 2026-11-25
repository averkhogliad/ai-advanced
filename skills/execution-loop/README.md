# execution-loop Skill

Managed execution of a prepared task specification: readiness check, planning, parallel
coders in isolated worktrees, independent review, staged squash-merge integration,
final quality gate, state persistence and recovery.

Professional competence is NOT owned by this Skill: every role contract names a
competence (development, testing, requirements-analysis, architecture) in the
vocabulary of the session role-routing rule, which resolves the (role, domain) pair
and enforces the specialization precondition in every session.

## Structure

| Path | Purpose |
|---|---|
| `SKILL.md` | Canonical loading policy, per-operation and per-role profiles |
| `workflows/execution-loop.md` | Process algorithm: STEP_01–STEP_10 |
| `commands.md` | `/execute-loop`, `/status`, `/pause-loop`, `/resume-loop`, `/cancel-loop`, notification formats |
| `roles/` | Process role contracts: Orchestrator, Planner, Coder, Reviewer, Integration Agent, QA |
| `references/` | Canonical sources: state schema (WAL), state machine, agent contracts, git lifecycle |
| `adapters/` | Command registration per harness (`opencode/`, `claude/`), `install.ps1` |

## Install commands

From `adapters/`:

    pwsh install.ps1                          # opencode, project scope
    pwsh install.ps1 -Scope global            # opencode, global registry
    pwsh install.ps1 -Harness claude          # claude, project scope

Command semantics stay canonical in `commands.md`; the invocation contract is
`SKILL.md`, section 2.1 (bare command names work without registry stubs).
