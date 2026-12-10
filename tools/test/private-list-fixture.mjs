// A made-up private list in the documented two-part form (docs/dev-guide.md, "Private
// information"): pattern lines and a public identity, shared by the check-private,
// check-commit, release-scan and hook tests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { compilePattern } from "../check-private.mjs";

/** Pattern lines as a pattern file holds them. */
export const FIXTURE_PATTERNS = [
  "(?<![\\p{L}\\p{N}_])Jane Roe(?![\\p{L}\\p{N}_])",
  "(?<![\\p{L}\\p{N}_])jane\\.roe@example\\.org(?![\\p{L}\\p{N}_])",
  "(?<![\\p{L}\\p{N}_])Quillfeather(?![\\p{L}\\p{N}_])",
  "(?<![\\p{L}\\p{N}_])(?-i:ZAP)(?![\\p{L}\\p{N}_])",
];

/** The public identity file's content. */
export const FIXTURE_IDENTITY = { handle: "Octo99", publicIdentity: { name: "Octo99", email: "12345+Octo99@users.noreply.github.com" } };

/** The source label FIXTURE_LIST gives pattern `i` (0-based). */
export const fixtureSource = (i) => `fixture:${i + 1}`;

/** The in-memory private list of the fixture, as loadPrivateList builds it. */
export const FIXTURE_LIST = {
  patterns: FIXTURE_PATTERNS.map((line, i) => compilePattern(line, fixtureSource(i))),
  sources: ["fixture"],
  ...FIXTURE_IDENTITY,
};

/**
 * Writes `patterns` and `identity` to a pattern file and an identity file in a new temp
 * folder. Returns { dir, patternsFile, identityFile, env } with `env` the variables that
 * point the guard at them (LS_PRIVATE_PATTERNS, LS_PUBLIC_IDENTITY); remove `dir` afterwards.
 */
export function writeFixture(patterns = FIXTURE_PATTERNS, identity = FIXTURE_IDENTITY) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "private-list-"));
  const patternsFile = path.join(dir, "private-patterns.txt");
  const identityFile = path.join(dir, "public-identity.json");
  fs.writeFileSync(patternsFile, `# made-up test patterns\n\n${patterns.join("\n")}\n`);
  fs.writeFileSync(identityFile, JSON.stringify(identity));
  return { dir, patternsFile, identityFile, env: { LS_PRIVATE_PATTERNS: patternsFile, LS_PUBLIC_IDENTITY: identityFile } };
}
