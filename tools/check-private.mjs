#!/usr/bin/env node
// Refuses private information of the people working on this repo in tracked
// files (docs/adr/0002-public-repository.md):
//   - built in: the git user email, the OS user name as a path segment, absolute
//     user-home paths (use %USERPROFILE%, ~ or os.homedir() instead), links into the
//     Claude web app, session trailers and session-id front matter lines;
//   - the private patterns (kept outside the repo, never committed): one JavaScript
//     regular expression per line, compiled with flags "giu" (`(?-i:...)` for a
//     case-sensitive part), blank and `#` lines skipped. Files, in order of precedence:
//     $LS_PRIVATE_PATTERNS (a path list), the git config key `privacy.patternsFile`
//     (multi-valued), else ~/.config/common/private-patterns.txt (private everywhere)
//     and ~/.config/loose-screws/private-patterns.txt (this repository); missing files
//     are skipped (patternFiles, loadPatterns);
//   - the public identity (public values): $LS_PUBLIC_IDENTITY or
//     ~/.config/loose-screws/public-identity.json, { handle, publicIdentity: { name, email } }.
//     The GitHub `handle` is allowed only in its GitHub forms (the noreply address and
//     github.com/<handle> URLs); the public email is not the git-email finding.
// A finding names the pattern's file and line (`~/...:3`), never the matched value.
// Run by the per-file checks (pre-commit, Claude post-edit) on changed files and on every
// tracked file by pre-push and tools/ci.*; tools/check-commit.mjs and the release scanner
// (tools/lib/release-scan.mjs) reuse the loader. Tests: tools/test/check-private.test.mjs.
//   node tools/check-private.mjs        scan all tracked files, exit 1 on a finding

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Files the check reads (text; binaries and generated build output are skipped). */
export const SCANNED =
  /\.(rs|toml|ts|mjs|js|json|md|ron|txt|yml|yaml|html|css|ps1|sh|cmd|wgsl)$|(^|\/)(\.gitignore|\.gitattributes|CLAUDE\.md)$|(^|\/)\.githooks\//;

/** Placeholder user names allowed in example paths (tests, docs). */
export const PLACEHOLDER_USERS = new Set(["dev", "x", "user", "username", "you", "name", "public", "default"]);

/** The pattern files when neither $LS_PRIVATE_PATTERNS nor `privacy.patternsFile` names any (relative to the home folder). */
export const DEFAULT_PATTERN_FILES = [
  [".config", "common", "private-patterns.txt"],
  [".config", "loose-screws", "private-patterns.txt"],
];

/** Where the public identity lives when $LS_PUBLIC_IDENTITY is not set (relative to the home folder). */
export const DEFAULT_IDENTITY_PATH = [".config", "loose-screws", "public-identity.json"];

/** The git config key (multi-valued) naming pattern files. */
export const PATTERNS_CONFIG_KEY = "privacy.patternsFile";

/** Flags every pattern is compiled with: case-insensitive (`(?-i:...)` turns that off), Unicode. */
export const PATTERN_FLAGS = "giu";

/** How a finding names the handle outside its GitHub forms. */
export const HANDLE_KIND = "the GitHub handle outside its GitHub forms";

/** Built-in findings that need no private list: [pattern, reason]. */
export const BUILT_IN = [
  [/https?:\/\/(?:[\w-]+\.)*claude\.ai\b|\bclaude\.ai\//i, "a claude.ai link"],
  [/\bClaude-Session\s*:/i, "a Claude-Session line (a session trailer)"],
  [/\boriginSessionId\s*:/i, "an originSessionId line (a session id in front matter)"],
];

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `file` as shown in findings and errors: forward slashes, a home folder (`home` or this machine's) as `~`. */
export function shownPath(file, home = os.homedir()) {
  const norm = (p) => path.resolve(p).replace(/\\/g, "/");
  const f = norm(file);
  const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  // The longest home folder first: a test's home folder may lie inside this machine's.
  for (const h of [...new Set([norm(home), norm(os.homedir())])].map((x) => x.replace(/\/$/, "")).sort((a, b) => b.length - a.length)) {
    if (fold(f) === fold(h)) return "~";
    if (fold(f).startsWith(`${fold(h)}/`)) return `~${f.slice(h.length)}`;
  }
  return f;
}

function expandHome(p, home) {
  return p === "~" || /^~[\\/]/.test(p) ? path.join(home, p.slice(1)) : p;
}

/**
 * The pattern files, in order of precedence: $LS_PRIVATE_PATTERNS (a `path.delimiter`
 * separated list); else every value of the git config key `privacy.patternsFile` read in
 * `root`; else DEFAULT_PATTERN_FILES. `~` is expanded to `home`; relative paths resolve
 * against `root`.
 */
export function patternFiles(env = process.env, home = os.homedir(), root = process.cwd()) {
  let files = (env.LS_PRIVATE_PATTERNS ?? "").split(path.delimiter).filter((f) => f.trim() !== "");
  if (!files.length) {
    const r = spawnSync("git", ["config", "--get-all", PATTERNS_CONFIG_KEY], { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });
    files = r.status === 0 ? r.stdout.split(/\r?\n/).filter((f) => f.trim() !== "") : [];
  }
  if (!files.length) return DEFAULT_PATTERN_FILES.map((rel) => path.join(home, ...rel));
  return files.map((f) => path.resolve(root, expandHome(f.trim(), home)));
}

/** One pattern { re, source }; throws an error naming `source` (never the pattern) when `line` is no valid regular expression. */
export function compilePattern(line, source) {
  try {
    return { re: new RegExp(line, PATTERN_FLAGS), source };
  } catch {
    throw new Error(`${source}: not a valid regular expression (flags ${PATTERN_FLAGS})`);
  }
}

/**
 * The compiled patterns of `files`: [{ re, source }], `source` = `<file>:<line>` with the
 * home folder as `~`. A missing file is skipped; a line that is no valid regular expression
 * throws an error naming its file and line (never its text). Blank lines and `#` lines are skipped.
 */
export function loadPatterns(files, home = os.homedir()) {
  const out = [];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const shown = shownPath(file, home);
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      if (line === "" || line.startsWith("#")) return;
      out.push(compilePattern(line, `${shown}:${i + 1}`));
    });
  }
  return out;
}

/**
 * The public identity ({ handle, publicIdentity: { name, email } }, both public values) from
 * $LS_PUBLIC_IDENTITY or DEFAULT_IDENTITY_PATH; {} when the file is missing. Throws when it is not valid JSON.
 */
export function loadPublicIdentity(env = process.env, home = os.homedir()) {
  const file = env.LS_PUBLIC_IDENTITY || path.join(home, ...DEFAULT_IDENTITY_PATH);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${shownPath(file, home)}: not valid JSON`);
  }
  const handle = typeof json?.handle === "string" && json.handle.trim() !== "" ? json.handle.trim() : undefined;
  const pub = json?.publicIdentity;
  const publicIdentity = pub && typeof pub.name === "string" && typeof pub.email === "string" ? { name: pub.name, email: pub.email } : undefined;
  return { handle, publicIdentity };
}

/**
 * The private list: { patterns: [{ re, source }], sources: [shown pattern files read], handle,
 * publicIdentity }, from the pattern files (patternFiles) and the public identity (loadPublicIdentity).
 */
export function loadPrivateList(env = process.env, home = os.homedir(), root = process.cwd()) {
  const files = patternFiles(env, home, root);
  const sources = files.filter((f) => fs.existsSync(f)).map((f) => shownPath(f, home));
  return { patterns: loadPatterns(files, home), sources, ...loadPublicIdentity(env, home) };
}

const WORD = "[\\p{L}\\p{N}_]";
const compiled = new WeakMap();

/** The handle's matcher and its allowed GitHub forms, or {} without a handle. */
function handleMatchers(list) {
  let c = compiled.get(list);
  if (c) return c;
  const h = list.handle && escape(list.handle);
  c = h
    ? {
        handle: new RegExp(`(?<!${WORD})${h}(?!${WORD})`, "iu"),
        forms: new RegExp(`\\d+\\+${h}@users\\.noreply\\.github\\.com|github\\.com/${h}(?![\\w-])`, "giu"),
      }
    : {};
  compiled.set(list, c);
  return c;
}

/** The kind of a finding of `pattern`: names its file and line, never what it matched. */
export const patternKind = (pattern) => `private pattern ${pattern.source}`;

/**
 * Private-list findings in `text`: [{ kind }], one per matching pattern, then the handle
 * outside its GitHub forms. `handle: false` skips the handle check (commit identities: the
 * public identity may be named after it). Findings never carry the matched value.
 */
export function findListValues(text, list, { handle = true } = {}) {
  if (!list) return [];
  const out = [];
  for (const p of list.patterns ?? []) {
    for (const m of text.matchAll(p.re)) {
      if (m[0] === "") continue;
      out.push({ kind: patternKind(p) });
      break;
    }
  }
  const c = handleMatchers(list);
  if (handle && c.handle) {
    const blanked = text.replace(c.forms, (m) => " ".repeat(m.length));
    if (c.handle.test(blanked)) out.push({ kind: HANDLE_KIND });
  }
  return out;
}

/** The private values of the person running the check (empty strings / null when unknown). */
export function privateValues(root = process.cwd(), env = process.env) {
  const email = spawnSync("git", ["config", "user.email"], { cwd: root, encoding: "utf8" }).stdout?.trim() ?? "";
  let user = "";
  try {
    user = os.userInfo().username ?? "";
  } catch {
    user = path.basename(os.homedir());
  }
  return { email, user, list: loadPrivateList(env, os.homedir(), root) };
}

/** Findings ("file:line: reason") for one file's content. */
export function findPrivate(rel, content, { email = "", user = "", list = null } = {}) {
  const out = [];
  const home = /\b[A-Za-z]:(?:\\\\|\\|\/)+Users(?:\\\\|\\|\/)+([^\\/\s"'`<>%$]+)|(?:^|[\s"'`(=])\/(?:c\/Users|home|Users)\/([^\/\s"'`<>%$]+)/gi;
  const userSeg = user.length >= 3 ? new RegExp(`(?:\\\\|/)${escape(user)}(?:\\\\|/|\\b)`, "i") : null;
  // The public commit address is meant to be published.
  const publicEmail = (list?.publicIdentity?.email ?? "").toLowerCase();
  const gitEmail = email && email.toLowerCase() !== publicEmail ? email.toLowerCase() : "";
  const lines = content.split("\n");
  lines.forEach((line, i) => {
    const at = `${rel}:${i + 1}`;
    if (gitEmail && line.toLowerCase().includes(gitEmail)) out.push(`${at}: contains the git user email`);
    for (const m of line.matchAll(home)) {
      const name = (m[1] ?? m[2] ?? "").toLowerCase();
      if (!PLACEHOLDER_USERS.has(name)) out.push(`${at}: absolute user-home path (use %USERPROFILE%, ~ or os.homedir())`);
    }
    if (userSeg && userSeg.test(line) && !out.some((f) => f.startsWith(`${at}:`))) out.push(`${at}: contains the OS user name as a path segment`);
    for (const [re, reason] of BUILT_IN) if (re.test(line)) out.push(`${at}: contains ${reason}`);
    for (const { kind } of findListValues(line, list)) out.push(`${at}: ${kind === HANDLE_KIND ? "contains" : "matches"} ${kind}`);
  });
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = spawnSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).stdout.split("\0").filter(Boolean);
  const values = privateValues(root);
  const findings = [];
  for (const rel of files) {
    if (!SCANNED.test(rel)) continue;
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    findings.push(...findPrivate(rel, fs.readFileSync(abs, "utf8"), values));
  }
  if (findings.length) {
    console.error(`check-private: ${findings.length} finding(s)\n${findings.slice(0, 40).join("\n")}`);
    process.exit(1);
  }
  const { patterns, sources } = values.list;
  const listed = `built-in checks and ${patterns.length} private pattern(s) from ${sources.length} file(s)`;
  console.log(`check-private: ${files.length} tracked files, no private information (${listed})`);
}
