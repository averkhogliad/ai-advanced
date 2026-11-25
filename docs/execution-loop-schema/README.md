# Execution Loop Schema diagrams

Mermaid sources (`loading.mmd`, `references.mmd`) reflect the split of the
`agent-role` skill (branch `feat/skill-split`): flattened `execution-loop` skill
layout and competence resolution via the session role-routing rule.

The stale `.png`/`.svg` renders are deleted; the `.mmd` sources are canonical.
To re-render:

    npx -y @mermaid-js/mermaid-cli -i loading.mmd -o loading.svg
    npx -y @mermaid-js/mermaid-cli -i references.mmd -o references.svg
