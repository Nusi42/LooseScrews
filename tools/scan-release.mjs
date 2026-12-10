#!/usr/bin/env node
// Release privacy scanner (docs/adr/0006-release-privacy.md): searches files and folders
// (recursively, zip and gzip contents included) for values that reveal the machine they
// were built on. Reports file, offset and kind of each finding, never the value; exits 1
// on any finding. The release builds run the same check on their output
// (tools/lib/release-scan.mjs).
//   node tools/scan-release.mjs <file-or-folder>...

import path from "node:path";

import { assertClean } from "./lib/release-scan.mjs";

const paths = process.argv.slice(2).map((p) => path.resolve(p));
if (paths.length === 0) {
  console.error("usage: node tools/scan-release.mjs <file-or-folder>...");
  process.exit(2);
}
assertClean(paths, "scan-release");
