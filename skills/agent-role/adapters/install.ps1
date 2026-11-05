# Installs Execution Loop command adapters into a harness command registry.
#
# Stubs carry a {{SKILL_DIR}} placeholder, replaced with the resolved skill
# directory at install time. Command semantics stay canonical in
# ../loop/commands.md; invocation contract: ../loop/SKILL.md, section 2.1.
#
# Usage (from this adapters directory):
#   pwsh install.ps1                                       # opencode, project scope (cwd)
#   pwsh install.ps1 -Scope global                         # global ~/.config/opencode/commands
#   pwsh install.ps1 -Harness claude -Scope project        # .claude/commands in cwd
#   pwsh install.ps1 -Scope global -SkillDir C:\Users\me\.agents\skills\agent-role

param(
    [ValidateSet('opencode', 'claude')]
    [string]$Harness = 'opencode',
    [ValidateSet('project', 'global')]
    [string]$Scope = 'project',
    [string]$SkillDir = ''
)

$ErrorActionPreference = 'Stop'
$repoSkillDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

if ([string]::IsNullOrWhiteSpace($SkillDir)) {
    if ($Scope -eq 'global') { $SkillDir = Join-Path $HOME '.agents\skills\agent-role' }
    else { $SkillDir = $repoSkillDir }
}
$SkillDir = (Resolve-Path $SkillDir).Path -replace '\\', '/'
if (-not (Test-Path (Join-Path $SkillDir 'loop/SKILL.md'))) {
    throw "Loop skill not found under '$SkillDir' (expected loop/SKILL.md)."
}

$registry = switch ($Harness) {
    'opencode' {
        switch ($Scope) {
            'project' { Join-Path (Get-Location).Path '.opencode\commands' }
            'global'  { Join-Path $HOME '.config\opencode\commands' }
        }
    }
    'claude' {
        switch ($Scope) {
            'project' { Join-Path (Get-Location).Path '.claude\commands' }
            'global'  { Join-Path $HOME '.claude\commands' }
        }
    }
}

New-Item -ItemType Directory -Force -Path $registry | Out-Null

$utf8 = [System.Text.UTF8Encoding]::new($false)
$installed = @()
Get-ChildItem (Join-Path $PSScriptRoot $Harness) -Filter '*.md' | ForEach-Object {
    $text = [System.IO.File]::ReadAllText($_.FullName)
    $text = $text.Replace('{{SKILL_DIR}}', $SkillDir)
    $target = Join-Path $registry $_.Name
    [System.IO.File]::WriteAllText($target, $text, $utf8)
    $installed += $target
}

"Installed $($installed.Count) Loop adapter(s) into: $registry"
"Skill directory: $SkillDir"
$installed | ForEach-Object { "  + $_" }