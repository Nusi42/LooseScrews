---
name: public-repo-content
description: The repository is public — tracked files and commit messages describe only what a cloner needs; personal development setup stays in untracked local files
metadata:
  type: feedback
---

Everything committed (code, comments, docs, decision records, guides, status files, these notes, commit messages) describes only what anyone who clones the project needs to build, test, use or release it. How and where the maintainer develops is never committed: personal folders and sync services or links into them, where keys or secrets are kept, removable media, the maintainer's computer and its hardware, virtual machines or WSL distributions, other projects on that machine, local tool setup, and the dates or reasons of personal choices about any of these. A decision of the maintainer that changes the project is recorded as a general rule of the project, without personal detail. Personal setup facts go only into untracked local files (`CLAUDE.local.md`, `.cargo/config.local.toml`, `.env.local`).
**Why:** the repository is public; the private-information guard (`tools/check-private.mjs`) catches names, emails and home paths, but not descriptions of a personal setup.
**How to apply:** check every file and commit message you write against this rule before saving; put this rule, in these words, into every builder or agent prompt you start; rewriting already published history needs the maintainer's explicit approval. See [[repo-docs-and-memory-layout]], [[orchestration-preferences]], [[next-steps]].
