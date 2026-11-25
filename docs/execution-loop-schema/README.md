# Execution Loop Schema diagrams

Mermaid sources (`loading.mmd`, `references.mmd`) reflect the split of the
`agent-role` skill (branch `feat/skill-split`): flattened `execution-loop` skill
layout and competence resolution via the session role-routing rule.

The `.png`/`.svg` renders and `index.html` are STALE until re-rendered:

    npx -y @mermaid-js/mermaid-cli -i loading.mmd -o loading.svg
    npx -y @mermaid-js/mermaid-cli -i references.mmd -o references.svg

Until then, the `.mmd` sources are authoritative.
