# Loop command harness stubs

Harness command registries do not scan the Skill directory, so the Dev Loop
commands (`/dev-loop plan`, `/dev-loop exec`, `/dev-loop status`,
`/dev-loop pause`, `/dev-loop resume`, `/dev-loop cancel`)
need a thin registration per harness to be invocable from the composer. The stubs here
are pointers only: command semantics remain canonical in the command files under
`../commands/` (registry: `index.md`), and the invocation contract (commands may also
arrive
as plain message text, `/` optional) is `../SKILL.md`, section 2.1.

These are registration stubs. In this Skill's vocabulary the word `adapter` means an
execution adapter — a different, planned mechanism (`../references/agent-contracts.md`,
section 14); it is not what this folder carries.

## Install

Distribution channel: the git repository carrying this Skill, installed by the
`skills` CLI; the canonical consumer flow (both scopes, update, CI restore) is the
repository root `README.md`. The CLI installs the Skill into the canonical catalog and
links it into the skill directories of the detected harnesses — it creates no records
in harness command registries, so the registration below stays a manual step.

1. Install the Skill: `npx skills add averkhogliad/ai-advanced --skill dev-loop` (scope and
   target harnesses per the repository root `README.md`).
2. Registration (manual fallback, the only registration mechanism): copy the router
   stub for the target from this folder into the harness command registry folder from
   the Layout table and replace `{{SKILL_DIR}}` in it with the installed skill directory
   (project install — `<repo-root>/.agents/skills/dev-loop`; global —
   `~/.agents/skills/dev-loop`).
3. Uninstall the Skill itself through the CLI (`npx skills remove dev-loop`, scope flag
   per the repository root `README.md`).

No target harnesses are prescribed: the CLI detects installed harnesses and offers the
interactive choice; `-a <agents>` exists for CI and non-interactive runs.

A name collision with a skill from another source is resolved on the consumer side by
`skills add … --rename <name>` (the installed copy is renamed; the lock keeps the
original `skillName`).

Telemetry and the skills.sh security audit: `DO_NOT_TRACK=1` or `DISABLE_TELEMETRY=1`
(and `--bypass-audit`) skip them — see the CLI docs.

## Uninstall

Delete the `dev-loop` router stub file from the harness registry folder; remove the
Skill itself through the CLI. No other files are touched.

## Config example

The project configuration template is `../references/config.example.yaml` (a copyable
template of `<repo-root>/dev-loop/config.yaml`); canonical defaults —
`../references/config.defaults.yaml`; registry and resolution rules of the provider —
`../providers/index.md`, rule 3.
