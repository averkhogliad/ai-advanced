# Loop command adapters

Harness command registries do not scan the Skill directory, so the Execution Loop
commands (`/execute-loop`, `/status`, `/pause-loop`, `/resume-loop`, `/cancel-loop`)
need a thin registration per harness to be invocable from the composer. The stubs here
are pointers only: command semantics remain canonical in `../commands.md`, and the
invocation contract (commands may also arrive as plain message text, `/` optional) is
`../SKILL.md`, section 2.1.

## Layout

| Folder | Copy into |
|---|---|
| `opencode/` | `.opencode/commands/` (project) or `~/.config/opencode/commands/` (global) |
| `claude/` | `.claude/commands/` (project) or `~/.claude/commands/` (global) |

Each stub contains a `{{SKILL_DIR}}` placeholder, substituted at install time.

## Install

The install script is removed pending rework. Drop the stub folder for a target
(`opencode/` or `claude/`) into the registry folder from the Layout table and
replace `{{SKILL_DIR}}` in each stub with the skill directory.

## Uninstall

Delete the five Loop stub files (`execute-loop`, `status`, `pause-loop`,
`resume-loop`, `cancel-loop`) from the harness registry folder. No other files are
touched.
