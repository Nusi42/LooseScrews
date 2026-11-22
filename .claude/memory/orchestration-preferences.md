---
name: orchestration-preferences
description: How implementation work is run — parallel agents in waves, a commit per wave
metadata:
  type: feedback
---
Implementation is orchestrated through subagents in waves defined in the milestone plan (one plan file per milestone). The orchestrator commits after each wave once builds and tests pass.
**Why:** decision of the maintainer.
**How to apply:** use workflows or agents; keep agents on disjoint directories per wave; commit between waves with messages under CLAUDE.md "Commits"; every agent prompt carries the rule in [[public-repo-content]]. Related: [[repo-docs-and-memory-layout]], [[disk-hygiene]].
