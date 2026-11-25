# Checks decoupling between the execution-loop and agent-role skills after the split.
#
# Rules enforced (case-sensitive):
#   - skills/execution-loop contains no concrete references to the agent-role skill:
#     no professional role identifiers, no paths escaping into agent-role directories.
#     References to the loop's OWN `roles/` directory (`../roles/` from `roles/`,
#     `references/`, `workflows/` subdirectories) are legitimate and not flagged.
#   - skills/agent-role contains no references back into the execution-loop skill.
#     `role-routing.md` is exempt: as the policy layer it names process skills in its
#     scope clause on purpose.
#
# Exit 0 = clean; exit 1 = violations found (printed).

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent

$loopPatterns = @(
    'senior-developer',
    'system-analyst',
    'software-architect',
    '`qa-engineer`',
    '\.\./\.\./roles/',
    '\.\./\.\./specializations/',
    'specializations/index',
    'roles/index\.md',
    'agent-role'
)
$rolePatterns = @(
    'execution-loop',
    'Execution Loop',
    'workflows/',
    'loop/'
)

function Find-Violations($root, $patterns, $label, $excludeFile) {
    $found = @()
    Get-ChildItem $root -Recurse -Filter *.md | ForEach-Object {
        if ($excludeFile -and $_.Name -eq $excludeFile) { return }
        $rel = $_.FullName.Substring($root.Length + 1)
        $lines = [System.IO.File]::ReadAllLines($_.FullName)
        for ($i = 0; $i -lt $lines.Length; $i++) {
            foreach ($p in $patterns) {
                if ($lines[$i] -cmatch $p) {
                    $found += "$label/${rel}:$($i + 1): matches /$p/"
                }
            }
        }
    }
    return $found
}

$violations = @()
$violations += Find-Violations (Join-Path $repo 'skills\execution-loop') $loopPatterns 'skills/execution-loop' $null
$violations += Find-Violations (Join-Path $repo 'skills\agent-role') $rolePatterns 'skills/agent-role' 'role-routing.md'

if ($violations.Count -gt 0) {
    $violations | ForEach-Object { "VIOLATION $_" }
    exit 1
}
'Decoupling check passed: no concrete cross-references found.'
exit 0
