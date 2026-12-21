# ai-advanced

Agent-skills repository: the `agent-role` and `dev-loop` Agent Skills — role routing
and the managed execution loop for AI coding agents. Distributed as a git repository
and installed with the [`skills` CLI](https://github.com/vercel-labs/skills)
(`npx skills`). No npm registry, no skill catalog — the repository itself is the
distribution channel. Skills are versioned by git tags; `skills-lock.json` in the
consuming project pins the exact commit.

## Requirements

- Node.js >= 22.20 (the `skills` CLI runs on Node).
- Both Skills are self-sufficient: their scripts run on Node built-ins, no
  dependency installation.

## Install

Both Skills, global (personal methodology across all projects):

```
npx skills add averkhogliad/ai-advanced --skill agent-role --skill dev-loop -g -y
```

Or both in the project (team reproducibility; `skills-lock.json` is committed):

```
npx skills add averkhogliad/ai-advanced --skill agent-role --skill dev-loop -a opencode -a claude-code -y
```

Same Skill set from the Sourcecraft mirror (public; any-git-URL source):

```
npx skills add https://sourcecraft.io/<sourcecraft-org>/ai-advanced.git --skill agent-role --skill dev-loop -g -y
```

The `skills` CLI pins the lock commit on hosts that support fetching by SHA
(GitHub, GitLab); on other hosts pin the tag explicitly when adding
(`@v0.1.0`) instead of relying on the lock commit.

The scope (global vs project) is an install-time choice (`-g` or the default project
scope); no harnesses are prescribed — the CLI detects installed harnesses and offers
the interactive target choice, `-a <agents>` is for CI and non-interactive runs.
`--skill`/`--exclude` pick Skills; `--copy` where symlinks are unavailable.
Try before installing: `npx skills use averkhogliad/ai-advanced@dev-loop`.

## Update

Updates are always explicit:

```
npx skills check      # read-only: what is stale, local changes; exit 1 → CI gate
npx skills update -g  # global scope
npx skills update -p  # project scope
```

Fresh clone / CI (project scope): `npx skills install` restores from
`skills-lock.json`; with `CI`/`GITHUB_ACTIONS` set, `--frozen-lockfile` is the
default. Pin the CLI version for a reproducible pipeline (`npx skills@<version>`).

dev-loop: update between cycles only, never inside an active one — the `RUNNING`
state and the loaded instructions must match versions.

## Prerequisites

- The session routing rule of `agent-role` (`role-routing.md`) must reach every
  session through the harness instructions mechanism — per-harness delivery is
  described in `skills/agent-role/README.md`.
- The methodology rules layer (`rules/` in this repository: confirmation protocol,
  documentation governance and others) is distributed manually, outside the
  installed Skills.

## Support matrix

Tested: OpenCode, Claude Code, Codex (smoke matrix: skill activation × scripts run).
Expected to work: the rest per the Agent Skills specification (supported agents and
skill directories — `docs/agents.md` of the `skills` CLI); the Skills' portable core
does not rely on `context: fork` or hooks.

## Notes

- Name collision with a skill from another source: `skills add … --rename <name>` on
  the consumer side.
- Repositories with authored skills of their own: `skills add … --gitignore` keeps
  the installed copies out of git; `skills install` restores them after a clone.
- Telemetry and the skills.sh security audit: `DO_NOT_TRACK=1` /
  `DISABLE_TELEMETRY=1` (and `--bypass-audit`) skip them — see the CLI docs.

## Layout

| Path | Purpose |
|---|---|
| `skills/agent-role/` | Role routing Skill: `SKILL.md`, `roles/`, `specializations/`, `role-routing.md`, `command.md` |
| `skills/dev-loop/` | Dev Loop process Skill: `SKILL.md`, `workflows/`, `commands/`, `providers/`, `roles/`, `references/`, `scripts/`, `harnesses/` |
| `rules/` | Methodology rules — manual layer, see Prerequisites |
| `docs/plans/` | Working plans, including the distribution plan |
