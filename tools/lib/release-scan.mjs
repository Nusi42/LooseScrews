// The release scanner (docs/adr/0006-release-privacy.md): no shipped file may reveal the
// machine it was built on. Reads every file byte for byte and searches it for this
// machine's values in UTF-8 and UTF-16LE: the home folder, the user name, the checkout
// and the master checkout it came from, the Cargo and rustup homes, the toolchain's
// sysroot, the target and temp folders, cloud-sync folder names, and the private patterns
// (tools/check-private.mjs loads them; searched as regular expressions over the bytes
// decoded as UTF-8 and as UTF-16LE at both byte alignments). Zip archives (nested ones
// too) are unpacked and gzip streams inflated with node:zlib. A finding names the file,
// the offset and the kind of value (for a pattern its file and line), never the value.
// Paths match case-insensitively, with either separator (and the doubled backslash of
// JSON or JS strings), without their drive letter.
// User-name rule: a name of 4 or more characters that is not a generic placeholder
// matches as a whole word; a shorter or generic name (`dev`, `user`, `runner`, ...)
// matches only as a path segment (between separators), because as a word it also
// appears in ordinary text and code.
//   machineNeedles(opts)           the needles for this machine (plus the private patterns)
//   scanBuffer(buf, needles)       findings in one buffer, archives unpacked
//   scanPaths(paths, needles)      findings in files and folders (recursively)
//   assertClean(paths, label)      exits the process with a report on any finding
// CLI: tools/scan-release.mjs. Tests: tools/test/release-scan.test.mjs.

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { PLACEHOLDER_USERS, loadPrivateList, patternKind } from "../check-private.mjs";
import { cargoHome, rustupHome, sysroot, targetDir } from "./release-flags.mjs";
import { masterOf } from "./push-plan.mjs";
import { REPO_ROOT } from "./work-folder.mjs";

/** Kinds of findings, named in reports. */
export const KINDS = {
  home: "the home folder",
  user: "the user name",
  repo: "the checkout folder",
  master: "the master checkout folder",
  target: "the Cargo target folder",
  cargoHome: "the Cargo home (registry sources)",
  rustupHome: "the rustup home",
  sysroot: "the toolchain sysroot",
  temp: "the temp folder",
  cloud: "a cloud-sync folder",
  unreadable: "an archive entry that could not be read (encrypted, zip64 or unknown method)",
};

/**
 * Cloud-sync folder names, matched as a path segment (after a separator). The private
 * patterns add the names used on the maintainer's machines; a sync folder under the home folder is
 * found as the home folder anyway.
 */
export const CLOUD_FOLDERS = ["Dropbox", "Google Drive", "My Drive", "iCloud Drive", "iCloudDrive", "Nextcloud", "ownCloud", "pCloud Drive", "Box Sync"];

/** Generic account names (placeholders and build-machine defaults) match only as a path segment. */
export const GENERIC_USERS = new Set([...PLACEHOLDER_USERS, "admin", "administrator", "root", "runner", "builder", "build", "ubuntu", "vagrant", "guest"]);

/** User names shorter than this match only as a path segment. */
export const MIN_WORD_USER = 4;

/** Path values with fewer segments below their root (`/tmp`, `C:\`) are too generic to search. */
export const MIN_PATH_SEGMENTS = 2;

const SEPS = ["\\", "/", "\\\\"];

/** The path's segments after its root (drive letter, UNC host or leading separators dropped). */
function segments(p) {
  return p
    .replace(/^[A-Za-z]:/, "")
    .split(/[\\/]+/)
    .filter(Boolean);
}

/**
 * Needles for a path value: its segments without the root, joined by each separator
 * spelling and led by one, case-insensitive; [] for a path with fewer than
 * MIN_PATH_SEGMENTS segments.
 */
export function pathNeedles(value, kind) {
  const segs = segments(value);
  if (segs.length < MIN_PATH_SEGMENTS) return [];
  return SEPS.map((s) => ({ text: s + segs.join(s), kind, caseless: true, word: false }));
}

/** Needles for a user name (see the user-name rule in the header). */
export function userNeedles(name) {
  const n = name.trim();
  if (!n) return [];
  if (n.length >= MIN_WORD_USER && !GENERIC_USERS.has(n.toLowerCase())) return [{ text: n, kind: KINDS.user, caseless: true, word: true }];
  const out = [];
  for (const a of SEPS) for (const b of SEPS) out.push({ text: a + n + b, kind: KINDS.user, caseless: true, word: false });
  return out;
}

/**
 * Needles for the private list's patterns: { re, kind } (the GitHub handle is public in its
 * GitHub forms and not searched).
 */
export function patternNeedles(list) {
  return (list?.patterns ?? []).map((p) => ({ re: p.re, kind: patternKind(p) }));
}

/**
 * The needles for a set of values: { home, users: [...], repo, master, target, cargoHome,
 * rustupHome, sysroot, temps: [...], list }.
 */
export function needlesFor(values) {
  const out = [];
  const paths = [
    ["home", values.home],
    ["repo", values.repo],
    ["master", values.master],
    ["target", values.target],
    ["cargoHome", values.cargoHome],
    ["rustupHome", values.rustupHome],
    ["sysroot", values.sysroot],
    ...(values.temps ?? []).map((t) => ["temp", t]),
  ];
  for (const [key, p] of paths) if (p) out.push(...pathNeedles(p, KINDS[key]));
  for (const u of new Set((values.users ?? []).filter(Boolean))) out.push(...userNeedles(u));
  for (const name of CLOUD_FOLDERS) for (const s of SEPS) out.push({ text: s + name, kind: KINDS.cloud, caseless: true, word: true });
  out.push(...patternNeedles(values.list));
  const seen = new Set();
  return out.filter((n) => {
    if (n.re) return true;
    const key = `${n.caseless ? n.text.toLowerCase() : n.text}\0${n.kind}`;
    return !seen.has(key) && seen.add(key);
  });
}

/** This machine's values (see needlesFor); `root` is the checkout. */
export function machineValues(root = REPO_ROOT, env = process.env) {
  const home = os.homedir();
  let account = "";
  try {
    account = os.userInfo().username ?? "";
  } catch {
    account = "";
  }
  const temps = [os.tmpdir(), env.TEMP, env.TMP, env.TMPDIR].filter(Boolean);
  return {
    home,
    users: [env.USERNAME, env.USER, account, path.basename(home)].filter(Boolean),
    repo: root,
    master: masterOf(root) ?? "",
    target: targetDir(root, env),
    cargoHome: cargoHome(env),
    rustupHome: rustupHome(env),
    sysroot: sysroot(root),
    temps,
    list: loadPrivateList(env, home, root),
  };
}

/** The needles for this machine. */
export function machineNeedles(root = REPO_ROOT, env = process.env) {
  return needlesFor(machineValues(root, env));
}

// ---- Searching -------------------------------------------------------------------------

/** Lower-cases ASCII letters in place of a copy (both UTF-8 and UTF-16LE stay aligned). */
function asciiLower(buf) {
  const out = Buffer.from(buf);
  for (let i = 0; i < out.length; i++) if (out[i] >= 0x41 && out[i] <= 0x5a) out[i] |= 0x20;
  return out;
}

/** A word character at a code point (letters, digits, `_`; non-ASCII counts as a letter). */
function wordChar(code) {
  return code === 0x5f || (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code >= 0x80;
}

/** The character code before `at` / after `end` in the encoding, or -1 at the buffer's edge. */
function before(buf, at, utf16) {
  if (utf16) return at >= 2 ? buf.readUInt16LE(at - 2) : -1;
  return at >= 1 ? buf[at - 1] : -1;
}
function after(buf, end, utf16) {
  if (utf16) return end + 1 < buf.length ? buf.readUInt16LE(end) : -1;
  return end < buf.length ? buf[end] : -1;
}

/** The needle's leading or trailing character is a separator: no word test on that side. */
const isSep = (ch) => ch === "\\" || ch === "/";

/**
 * The buffer's text views for pattern needles: [{ encoding, text, offset(index, match) }],
 * UTF-8 and UTF-16LE at byte alignments 0 and 1; offsets are byte offsets into `buf`.
 */
function textViews(buf) {
  const utf8 = buf.toString("utf8");
  const views = [{ encoding: "utf-8", text: utf8, offset: (i) => Buffer.byteLength(utf8.slice(0, i)), length: (m) => Buffer.byteLength(m) }];
  for (const align of [0, 1]) {
    if (buf.length - align < 2) continue;
    // Whole code units only: a trailing odd byte forms no character, and decoding an odd-length
    // buffer crashes some Node versions (heap corruption on Windows).
    const units = buf.subarray(align, align + ((buf.length - align) & ~1));
    views.push({ encoding: "utf-16le", text: units.toString("utf16le"), offset: (i) => 2 * i + align, length: (m) => 2 * m.length });
  }
  return views;
}

/** Raw findings [{ offset, length, kind, encoding }] of `needles` in one buffer (no archives). */
function searchBuffer(buf, needles) {
  const lower = asciiLower(buf);
  const out = [];
  let views;
  for (const n of needles) {
    if (n.re) {
      views ??= textViews(buf);
      for (const v of views) {
        for (const m of v.text.matchAll(n.re)) {
          if (m[0] !== "") out.push({ offset: v.offset(m.index), length: v.length(m[0]), kind: n.kind, encoding: v.encoding });
        }
      }
      continue;
    }
    for (const [encoding, utf16] of [
      ["utf-8", false],
      ["utf-16le", true],
    ]) {
      const text = n.caseless ? n.text.toLowerCase() : n.text;
      const pattern = Buffer.from(text, utf16 ? "utf16le" : "utf8");
      const hay = n.caseless ? lower : buf;
      for (let at = hay.indexOf(pattern); at >= 0; at = hay.indexOf(pattern, at + 1)) {
        const end = at + pattern.length;
        if (n.word) {
          const b = before(buf, at, utf16);
          const a = after(buf, end, utf16);
          if ((!isSep(n.text[0]) && b >= 0 && wordChar(b)) || (a >= 0 && wordChar(a))) continue;
        }
        out.push({ offset: at, length: pattern.length, kind: n.kind, encoding });
      }
    }
  }
  // A finding overlapping a longer one says nothing new (the user name in the home folder).
  out.sort((x, y) => y.length - x.length || x.offset - y.offset);
  const kept = [];
  for (const f of out) {
    if (!kept.some((k) => f.offset < k.offset + k.length && k.offset < f.offset + f.length)) kept.push(f);
  }
  return kept.sort((x, y) => x.offset - y.offset).map(({ offset, kind, encoding }) => ({ offset, kind, encoding }));
}

/** Zip entries of `buf` from its central directory: [{ name, method, flags, data }] or null when it is no zip. */
export function zipEntries(buf) {
  const min = Math.max(0, buf.length - 0xffff - 22);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let k = 0; k < count; k++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return entries;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    let data = null;
    if (csize !== 0xffffffff && local !== 0xffffffff && local + 30 <= buf.length && buf.readUInt32LE(local) === 0x04034b50) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      data = buf.subarray(start, start + csize);
    }
    entries.push({ name, method, flags, data });
  }
  return entries;
}

/** The entry's uncompressed bytes, or null when they cannot be read. */
function entryBytes(e) {
  if (!e.data || e.flags & 1) return null;
  try {
    if (e.method === 0) return e.data;
    if (e.method === 8) return zlib.inflateRawSync(e.data);
  } catch {
    return null;
  }
  return null;
}

/**
 * Findings [{ where: [...entry names], offset, kind, encoding }] in `buf`: the raw bytes,
 * then every zip entry (recursively) and the inflated content of a gzip stream. An entry
 * name that is itself a finding is shown as `#<index>`.
 */
export function scanBuffer(buf, needles, depth = 0) {
  const out = searchBuffer(buf, needles).map((f) => ({ where: [], ...f }));
  if (depth > 8) return out;
  const nested = (label, bytes) => {
    for (const f of scanBuffer(bytes, needles, depth + 1)) out.push({ ...f, where: [label, ...f.where] });
  };
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    let inflated = null;
    try {
      inflated = zlib.gunzipSync(buf);
    } catch {
      out.push({ where: ["(gzip)"], offset: 0, kind: KINDS.unreadable, encoding: "-" });
    }
    if (inflated) nested("(gzip)", inflated);
  }
  const entries = buf.length >= 22 ? zipEntries(buf) : null;
  if (entries) {
    entries.forEach((e, i) => {
      const label = searchBuffer(Buffer.from(e.name, "utf8"), needles).length ? `#${i}` : e.name;
      if (e.name.endsWith("/") && e.data?.length === 0) return;
      const bytes = entryBytes(e);
      if (bytes === null) out.push({ where: [label], offset: 0, kind: KINDS.unreadable, encoding: "-" });
      else nested(label, bytes);
    });
  }
  return out;
}

/** Every file under `p` (a file or a folder), sorted. */
function filesUnder(p) {
  const st = fs.lstatSync(p);
  if (st.isFile()) return [p];
  if (!st.isDirectory()) return [];
  return fs
    .readdirSync(p)
    .sort()
    .flatMap((name) => filesUnder(path.join(p, name)));
}

/** Findings [{ file, where, offset, kind, encoding }] in the files and folders `paths`. */
export function scanPaths(paths, needles) {
  const out = [];
  for (const p of paths) {
    for (const file of filesUnder(p)) {
      for (const f of scanBuffer(fs.readFileSync(file), needles)) out.push({ file, ...f });
    }
  }
  return out;
}

/** The file as shown in a report: relative to `cwd` when inside it. */
function shown(file, cwd) {
  const rel = path.relative(cwd, file);
  return (rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : path.basename(file)).replace(/\\/g, "/");
}

/** One report line: file, entries, offset, encoding and kind; never the value. */
export function formatFinding(f, cwd = process.cwd()) {
  const where = [shown(f.file, cwd), ...f.where].join("!");
  return `${where}: offset ${f.offset} (${f.encoding}): ${f.kind}`;
}

/** Findings counted by kind: { kind: count }. */
export function countByKind(findings) {
  const out = {};
  for (const f of findings) out[f.kind] = (out[f.kind] ?? 0) + 1;
  return out;
}

/** Scans `paths` with this machine's needles; prints a summary; exits with 1 on any finding. */
export function assertClean(paths, label, { root = REPO_ROOT, env = process.env } = {}) {
  const needles = machineNeedles(root, env);
  const findings = scanPaths(paths, needles);
  const files = paths.reduce((n, p) => n + filesUnder(p).length, 0);
  if (findings.length) {
    console.error(`${label}: release privacy scan: ${findings.length} finding(s) in ${files} file(s) (docs/adr/0006-release-privacy.md)`);
    for (const line of findings.slice(0, 60).map((f) => formatFinding(f))) console.error(`  ${line}`);
    for (const [kind, n] of Object.entries(countByKind(findings))) console.error(`  ${n} x ${kind}`);
    process.exit(1);
  }
  console.log(`${label}: release privacy scan: ${files} file(s), no findings`);
}
