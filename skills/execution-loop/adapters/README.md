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

From this directory:

    pwsh install.ps1                          # opencode, project scope (current dir)
    pwsh install.ps1 -Scope global            # opencode, global registry + global skill copy
    pwsh install.ps1 -Harness claude          # claude, project scope
    pwsh install.ps1 -Harness claude -Scope global

The installer overrides only same-named stub files and reports each written path.

## Uninstall

Delete the five Loop stub files (`execute-loop`, `status`, `pause-loop`,
`resume-loop`, `cancel-loop`) from the harness registry folder. No other files are
touched.
