#!/usr/bin/env bash
# Full local CI: formatting, generated docs, dependency licenses, lints, tests (native + wasm32), WASM release build, web build,
# WASM-vs-native determinism cross-check. The end-to-end soak run is separate: tools/e2e.sh.
# Usage: tools/ci.sh   (run from anywhere; honours CARGO_TARGET_DIR if set)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
node "$ROOT/tools/work-folders.mjs" guard "tools/ci.sh"

step() { printf '\n==> %s\n' "$*"; }

step "cargo fmt --check"
cargo fmt --all -- --check

step "generated reference docs are current (userDocs/reference from data/)"
node "$ROOT/tools/gen-weapon-docs.mjs" --check

step "no wildcard binds outside the allowlist; no private information"
node "$ROOT/tools/check-binds.mjs"
node "$ROOT/tools/check-private.mjs"

step "dependency licenses: no GPL, LGPL or AGPL (npm lockfiles; Rust: deny.toml)"
node "$ROOT/tools/check-licenses.mjs"
if command -v cargo-deny >/dev/null 2>&1; then
  cargo deny check licenses
else
  echo "skipped: cargo-deny not installed"
fi

step "tools tests (hooks, guards, README recorder)"
# The README recorder's tests need its gifenc (tools/readme-media/package.json).
npm ci --prefix "$ROOT/tools/readme-media" --no-audit --no-fund
node --test "tools/test/*.test.mjs"

step "cargo clippy (workspace, all targets, -D warnings)"
cargo clippy --workspace --all-targets -- -D warnings

step "cargo test --workspace"
cargo test --workspace

step "ls-server timing accuracy (strict, serial: ignored in the parallel run)"
cargo test -p ls-server --lib timing::tests::wait_until_is_accurate -- --ignored --test-threads=1

step "cargo test -p ls-bots --release (bot end-to-end tests are ignored in debug builds)"
cargo test -p ls-bots --release

step "cargo test -p ls-game --release (The Squeeze remesh benchmark, Hot Reactor 8-bot match, match-setup sweep)"
cargo test -p ls-game --release

step "unit tests on wasm32: ls-math, ls-net, ls-sim, ls-worldgen, ls-game (Node via wasm-bindgen-test-runner)"
if command -v wasm-bindgen-test-runner >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
  CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUNNER=wasm-bindgen-test-runner \
    cargo test --release -p ls-math -p ls-net -p ls-sim -p ls-worldgen --target wasm32-unknown-unknown
  # ls-game: unit tests only (its integration tests need threads and sockets).
  CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUNNER=wasm-bindgen-test-runner \
    cargo test --release -p ls-game --lib --target wasm32-unknown-unknown
else
  echo "skipped: wasm-bindgen-test-runner or node not found"
fi

step "release build of ls-wasm (wasm32; paths remapped, privacy scan: docs/adr/0006-release-privacy.md)"
node "$ROOT/tools/release-build.mjs" -p ls-wasm --target wasm32-unknown-unknown

step "web: install, typecheck, test, build"
cd "$ROOT/web"
if [ -f package-lock.json ]; then npm ci; else npm install; fi
npm run typecheck
npm test
npm run build

step "determinism cross-check: WASM golden hashes vs native fixture (Node)"
node "$ROOT/tools/determinism-check.mjs"

step "browser smoke test (optional: Chrome or Edge with WebGPU; tools/browser-smoke.sh)"
if [ -n "${LS_SKIP_BROWSER_SMOKE:-}" ]; then
  echo "skipped: LS_SKIP_BROWSER_SMOKE is set"
elif ! node "$ROOT/tools/browser-smoke/smoke.mjs" --find-browser >/dev/null; then
  echo "skipped: no Chrome or Edge found (set LS_BROWSER to use another Chromium browser)"
else
  cd "$ROOT"
  node "$ROOT/tools/release-build.mjs" -p ls-server -p ls-directory
  # The web client was built above.
  "$ROOT/tools/browser-smoke.sh" --skip-build
fi

printf '\nCI passed.\n'
