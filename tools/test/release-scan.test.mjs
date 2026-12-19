// tools/lib/release-scan.mjs and tools/scan-release.mjs: shipped files reveal nothing about
// the machine they were built on. Values are made up (C:\work\project, /home/dev/...); the
// CLI test builds its sample from this machine's home folder at run time and checks that
// the report never contains it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { KINDS, countByKind, formatFinding, needlesFor, scanBuffer, scanPaths } from "../lib/release-scan.mjs";
import { FIXTURE_LIST, fixtureSource } from "./private-list-fixture.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const B = "\\";
const LONG = ["quen", "tinx"].join("");

const values = {
  home: `/home/${"dev"}`,
  users: ["dev", LONG],
  repo: `C:${B}work${B}project`,
  target: `C:${B}work${B}project${B}target`,
  cargoHome: `D:${B}tools${B}cargo`,
  sysroot: `D:${B}tools${B}rustup${B}toolchains${B}stable`,
  temps: ["/tmp", `D:${B}scratch${B}tmp`],
  list: FIXTURE_LIST,
};
const needles = needlesFor(values);
const kinds = (buf) => scanBuffer(buf, needles).map((f) => f.kind);

/** A zip archive of `entries` ({ name, data, store?, flags? }), written by hand (no dependencies). */
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = e.store ? e.data : zlib.deflateRawSync(e.data);
    const method = e.store ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(e.flags ?? 0, 8);
    head.writeUInt16LE(method, 10);
    head.writeUInt32LE(data.length, 20);
    head.writeUInt32LE(e.data.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    central.push(head, name);
    offset += local.length + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("paths are found in UTF-8 with either separator, any case and any drive spelling", () => {
  for (const s of [`x C:${B}work${B}project${B}src y`, "x c:/WORK/project/src", "x /c/work/project", `"C:${B}${B}work${B}${B}project"`]) {
    assert.deepEqual(kinds(Buffer.from(s)), [KINDS.repo], s);
  }
});

test("UTF-16LE text is found too", () => {
  const buf = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(`D:${B}tools${B}cargo${B}registry${B}src`, "utf16le")]);
  const found = scanBuffer(buf, needles);
  assert.deepEqual(
    found.map((f) => [f.kind, f.encoding]),
    [[KINDS.cargoHome, "utf-16le"]],
  );
});

test("the most specific folder names the finding; the user name inside the home folder is not repeated", () => {
  assert.deepEqual(kinds(Buffer.from(`C:/work/project/target/release/x`)), [KINDS.target]);
  assert.deepEqual(kinds(Buffer.from(`D:/tools/rustup/toolchains/stable/lib`)), [KINDS.sysroot]);
  assert.deepEqual(kinds(Buffer.from("open /home/dev/x")), [KINDS.home]);
});

test("a long user name matches as a whole word, a short or generic one only as a path segment", () => {
  assert.deepEqual(kinds(Buffer.from(`by ${LONG.toUpperCase()}.`)), [KINDS.user]);
  assert.deepEqual(kinds(Buffer.from(`${LONG}y and x${LONG}`)), []);
  assert.deepEqual(kinds(Buffer.from("dev build, devtools")), []);
  assert.deepEqual(kinds(Buffer.from(`E:${B}dev${B}x`)), [KINDS.user]);
});

test("too generic paths (one segment, like /tmp) are not searched; deeper temp folders are", () => {
  assert.deepEqual(kinds(Buffer.from("write /tmp/x")), []);
  assert.deepEqual(kinds(Buffer.from("D:/scratch/tmp/a")), [KINDS.temp]);
});

const patternKind = (i) => `private pattern ${fixtureSource(i)}`;

test("private patterns match in UTF-8 with byte offsets, (?-i:) ones with their case; the handle is not searched", () => {
  assert.deepEqual(kinds(Buffer.from("made by jane roe")), [patternKind(0)]);
  assert.deepEqual(kinds(Buffer.from("ZAP zap")), [patternKind(3)]);
  assert.deepEqual(kinds(Buffer.from("github.com/Octo99/x")), []);
  const found = scanBuffer(Buffer.from("héé Quillfeather"), needles);
  assert.deepEqual(found, [{ where: [], offset: 6, kind: patternKind(2), encoding: "utf-8" }]);
});

test("private patterns match in UTF-16LE at an even and an odd byte offset", () => {
  for (const lead of [Buffer.from([0, 1]), Buffer.from([0, 1, 2])]) {
    const buf = Buffer.concat([lead, Buffer.from("by Jane Roe.", "utf16le")]);
    assert.deepEqual(scanBuffer(buf, needles), [{ where: [], offset: lead.length + 6, kind: patternKind(0), encoding: "utf-16le" }]);
  }
});

test("buffers of any length scan without decoding a partial UTF-16 code unit", () => {
  const text = Buffer.alloc(2048, "ab");
  for (let n = 1; n <= text.length; n++) assert.deepEqual(scanBuffer(text.subarray(0, n), needles), []);
});

test("a private pattern inside a zip is found; the report names the pattern's file and line, not the text", () => {
  const archive = zip([{ name: "notes.txt", data: Buffer.from("thanks, Quillfeather") }]);
  const found = scanBuffer(archive, needles);
  assert.deepEqual(found, [{ where: ["notes.txt"], offset: 8, kind: patternKind(2), encoding: "utf-8" }]);
  const line = formatFinding({ file: path.join(os.tmpdir(), "a.zip"), ...found[0] }, os.tmpdir());
  assert.equal(line, `a.zip!notes.txt: offset 8 (utf-8): private pattern ${fixtureSource(2)}`);
  assert.doesNotMatch(line, /quill/i);
});

test("cloud-sync folder names are found as path segments", () => {
  assert.deepEqual(kinds(Buffer.from("E:/Dropbox/x")), [KINDS.cloud]);
  assert.deepEqual(kinds(Buffer.from("Dropbox support")), []);
});

test("zip entries are unpacked, nested zips and gzip streams too", () => {
  const inner = zip([{ name: "deep/lib.js", data: Buffer.from("at C:/work/project/x") }]);
  const outer = zip([
    { name: "readme.txt", data: Buffer.from("nothing here") },
    { name: "inner.zip", data: inner, store: true },
    { name: "data.gz", data: zlib.gzipSync(Buffer.from(`D:${B}tools${B}cargo${B}r`, "utf16le")) },
  ]);
  const found = scanBuffer(outer, needles);
  assert.deepEqual(
    found.map((f) => [f.where.join("!"), f.kind, f.encoding]),
    [
      ["inner.zip!deep/lib.js", KINDS.repo, "utf-8"],
      ["data.gz!(gzip)", KINDS.cargoHome, "utf-16le"],
    ],
  );
});

test("an encrypted zip entry is a finding (it cannot be checked)", () => {
  const found = scanBuffer(zip([{ name: "secret.bin", data: Buffer.from("x"), flags: 1 }]), needles);
  assert.deepEqual(
    found.map((f) => f.kind),
    [KINDS.unreadable],
  );
});

test("an entry name with a finding is shown by its index", () => {
  const found = scanBuffer(zip([{ name: "C:/work/project/a.txt", data: Buffer.from("C:/work/project") }]), needles);
  assert.ok(found.some((f) => f.where[0] === "#0"));
  assert.ok(found.every((f) => !f.where.join("").includes("work")));
});

test("reports name file, offset, encoding and kind, never the value", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-scan-"));
  try {
    fs.mkdirSync(path.join(dir, "sub"));
    fs.writeFileSync(path.join(dir, "sub", "a.js"), "let p = 'C:/work/project/src';");
    fs.writeFileSync(path.join(dir, "clean.txt"), "fine");
    const findings = scanPaths([dir], needles);
    assert.equal(findings.length, 1);
    const line = formatFinding(findings[0], dir);
    assert.equal(line, `sub/a.js: offset 11 (utf-8): ${KINDS.repo}`);
    assert.ok(!/work|project/i.test(line));
    assert.deepEqual(countByKind(findings), { [KINDS.repo]: 1 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI finds this machine's home folder and does not print it", (t) => {
  const home = os.homedir();
  if (home.replace(/^[A-Za-z]:/, "").split(/[\\/]+/).filter(Boolean).length < 2) {
    t.skip("the home folder is too short to be searched");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-scan-cli-"));
  try {
    fs.writeFileSync(path.join(dir, "a.bin"), Buffer.concat([Buffer.from("x "), Buffer.from(path.join(home, "src", "lib.rs"), "utf16le")]));
    fs.writeFileSync(path.join(dir, "b.txt"), "clean");
    const env = { ...process.env, LS_PRIVATE_PATTERNS: path.join(dir, "no-patterns.txt"), LS_PUBLIC_IDENTITY: path.join(dir, "no-identity.json") };
    const r = spawnSync(process.execPath, [path.join(ROOT, "tools", "scan-release.mjs"), dir], { encoding: "utf8", env });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 1, out);
    assert.match(out, /a\.bin: offset \d+ \(utf-16le\): the home folder/);
    assert.ok(!out.toLowerCase().includes(home.toLowerCase()), "the home folder is not printed");
    assert.ok(!out.toLowerCase().includes(path.basename(home).toLowerCase()), "the user name is not printed");
    const clean = spawnSync(process.execPath, [path.join(ROOT, "tools", "scan-release.mjs"), path.join(dir, "b.txt")], { encoding: "utf8", env });
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
