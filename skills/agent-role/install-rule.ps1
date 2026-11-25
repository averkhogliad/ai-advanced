# Installs the agent-role session rule (role-routing.md) into a harness instruction
# mechanism. The rule must reach every session, including subagent sessions.
#
# opencode:
#   global  — the rule is delivered with the skill copy at
#             ~/.agents/skills/agent-role/role-routing.md; the installer verifies the
#             file and prints the `instructions` config entry. No files are modified.
#   project — copies the rule into <cwd>/rules/role-routing.md and prints the
#             `instructions` config entry to add.
# claude:
#   global  — appends or refreshes a marked rule block in ~/.claude/CLAUDE.md.
#   project — same in <cwd>/CLAUDE.md.
#
# Usage (from the agent-role skill directory):
#   pwsh install-rule.ps1                                  # opencode, global scope
#   pwsh install-rule.ps1 -Scope project                   # opencode, project scope (cwd)
#   pwsh install-rule.ps1 -Harness claude -Scope global

param(
    [ValidateSet('opencode', 'claude')]
    [string]$Harness = 'opencode',
    [ValidateSet('project', 'global')]
    [string]$Scope = 'global'
)

$ErrorActionPreference = 'Stop'
$rulePath = (Resolve-Path (Join-Path $PSScriptRoot 'role-routing.md')).Path
$beginMarker = '<!-- agent-role:role-routing begin -->'
$endMarker = '<!-- agent-role:role-routing end -->'

if ($Harness -eq 'opencode') {
    if ($Scope -eq 'global') {
        $target = Join-Path $HOME '.agents\skills\agent-role\role-routing.md'
        if (Test-Path $target) {
            "Rule already deployed: $target"
        } else {
            "WARNING: rule not found at '$target'. Deploy the skill first " +
            "(copy this skill directory there), then re-run."
        }
        "Config entry (opencode.jsonc `instructions`, keep present):"
        "  `"$($target -replace '\\', '/')`""
    } else {
        $dir = Join-Path (Get-Location).Path 'rules'
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $target = Join-Path $dir 'role-routing.md'
        Copy-Item $rulePath $target -Force
        "Rule copied to: $target"
        "Add to opencode.jsonc `instructions` (project or user config):"
        "  `"rules/role-routing.md`""
    }
} else {
    $target = if ($Scope -eq 'global') { Join-Path $HOME '.claude\CLAUDE.md' }
               else { Join-Path (Get-Location).Path 'CLAUDE.md' }
    $dir = Split-Path $target -Parent
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $ruleText = [System.IO.File]::ReadAllText($rulePath).TrimEnd()
    $block = "$beginMarker`n$ruleText`n$endMarker"
    $existing = if (Test-Path $target) { [System.IO.File]::ReadAllText($target) } else { '' }
    $pattern = [regex]::Escape($beginMarker) + '[\s\S]*?' + [regex]::Escape($endMarker)
    if ($existing -match $pattern) {
        $updated = [regex]::Replace($existing, $pattern, $block)
    } else {
        $updated = $existing.TrimEnd() + "`n`n" + $block + "`n"
    }
    [System.IO.File]::WriteAllText($target, $updated, [System.Text.UTF8Encoding]::new($false))
    "Rule block refreshed in: $target"
}
