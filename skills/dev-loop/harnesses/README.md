# Loop command harness stubs

Harness command registries do not scan the Skill directory, so the Dev Loop
commands (`/dev-loop plan`, `/dev-loop exec`, `/dev-loop status`,
`/dev-loop pause`, `/dev-loop resume`, `/dev-loop cancel`)
need a thin registration per harness to be invocable from the composer. The stubs here
are pointers only: command semantics remain canonical in `../commands/index.md`
and `../commands/plan.md`, and the invocation contract (commands may also arrive
as plain message text, `/` optional) is `../SKILL.md`, section 2.1.

## Layout

| Folder | Copy into |
|---|---|
| `opencode/` | `.opencode/commands/` (project) or `~/.config/opencode/commands/` (global) |
| `claude/` | `.claude/commands/` (project) or `~/.claude/commands/` (global) |

The router stub contains a `{{SKILL_DIR}}` placeholder, substituted at install time.

## Install

The install script is removed pending rework. Drop the router stub for a target
(`opencode/` or `claude/`) into the registry folder from the Layout table and
replace `{{SKILL_DIR}}` in it with the skill directory.

## Uninstall

Delete the `dev-loop` router stub file from the harness registry folder. No other
files are touched.
