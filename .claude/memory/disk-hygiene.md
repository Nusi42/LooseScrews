---
name: disk-hygiene
description: Build output of parallel packages must not pile up — packages build into target/pkg, folders are cleaned after each green wave
metadata:
  type: feedback
---
Package agents build into `CARGO_TARGET_DIR=target/pkg` in their work folder (the same name every wave, so the next wave reuses it), never a per-package name. After a wave is integrated, green and on `main`, run `node tools/work-folders.mjs clean <n>...` from win1 for every package folder whose agent has finished (branch to main, all untracked and ignored files removed except local settings and `node_modules`, which pre-push needs for the web typecheck). A refusal names unsaved work: report it, never force it. In win1 keep `target/debug`, `target/release` and `target/wasm32-unknown-unknown` and remove other subfolders by hand.
**Why:** per-package target folders once grew to about 358 GB across eleven folders and nearly filled the disk.
**How to apply:** put `CARGO_TARGET_DIR=target/pkg` into every package prompt; make the `clean` call the last step of an integration (the command takes folder numbers only, because a folder at `main` with a clean tree may still have an agent building in it). Details: `docs/dev-guide.md` "Work folders". See [[orchestration-preferences]], [[next-steps]].
