#!/usr/bin/env node
// Release build of shipped Rust binaries (docs/adr/0006-release-privacy.md):
// `cargo build --release <args>` with every local path remapped to a neutral one, then the
// release privacy scan of the executables and cdylibs it produced; exits 1 on a failed
// build or a finding. Honours CARGO_TARGET_DIR and the rustflags already in effect.
//   node tools/release-build.mjs -p ls-server -p ls-directory
//   node tools/release-build.mjs -p ls-wasm --target wasm32-unknown-unknown

import { cargoRelease } from "./lib/release-flags.mjs";
import { assertWorkFolder } from "./lib/work-folder.mjs";

assertWorkFolder("tools/release-build.mjs");
const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("usage: node tools/release-build.mjs <cargo build arguments, e.g. -p ls-server>");
  process.exit(2);
}
cargoRelease(args, { label: "release-build" });
