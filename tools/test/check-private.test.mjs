// tools/check-private.mjs: private information never reaches tracked files.
// The fixtures are assembled at runtime so this file itself holds no user-home
// path, session link or session line; the private patterns are made-up fixtures.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { HANDLE_KIND, findListValues, findPrivate, loadPatterns, loadPrivateList, patternFiles, shownPath } from "../check-private.mjs";
import { FIXTURE_IDENTITY, FIXTURE_LIST, fixtureSource, writeFixture } from "./private-list-fixture.mjs";

const U = ["j", "doe"].join("");
const who = { email: `someone@${"example"}.org`, user: U };
const B = "\\";


test("absolute user-home paths are refused in every spelling", () => {
  const lines = [
    `C:${B}Users${B}${U}${B}repo`,
    `C:/Users/${U}/repo`,
    `cd /c/Users/${U}/x`,
    `p = "C:${B}${B}Users${B}${B}${U}${B}${B}x"`,
    `x /home/${U}/y`,
  ];
  for (const line of lines) assert.equal(findPrivate("f.md", line, who).length, 1, line);
});

test("placeholders and portable paths pass", () => {
  const lines = [`%USERPROFILE%${B}work${B}x`, "~/work/x", `C:${B}Users${B}dev${B}x`, "os.homedir()", "C:/Users/x/Some Folder/repo"];
  for (const line of lines) assert.deepEqual(findPrivate("f.md", line, who), [], line);
});

test("the git email and the OS user name are refused", () => {
  assert.equal(findPrivate("f.md", `mail ${who.email}`, who).length, 1);
  assert.equal(findPrivate("f.md", `D:${B}work${B}${U}${B}x`, who).length, 1);
  assert.deepEqual(findPrivate("f.md", `${U}not a path`, who), []);
});

test("session links and session lines are refused without a private list", () => {
  const ai = ["claude", "ai"].join(".");
  const lines = [
    `see https://${ai}/code/session_x`,
    `doc ${ai}/artifact/abc`,
    `${["Claude", "Session"].join("-")}: https://example.org/s`,
    `${["origin", "SessionId"].join("")}: 1234`,
  ];
  for (const line of lines) assert.equal(findPrivate("f.md", line, {}).length, 1, line);
  assert.deepEqual(findPrivate("f.md", `the ${ai} web app and anthropic.com`, {}), []);
});

test("pattern matches name the pattern's file and line, never the matched text", () => {
  const found = (text) => findListValues(text, FIXTURE_LIST).map((f) => f.kind);
  assert.deepEqual(found("by jane roe today"), [`private pattern ${fixtureSource(0)}`]);
  assert.deepEqual(found("Roebuck and Quillfeathers"), []);
  assert.deepEqual(found("mail JANE.ROE@example.org"), [`private pattern ${fixtureSource(1)}`]);
  assert.deepEqual(found("quillfeather notes, Quillfeather again"), [`private pattern ${fixtureSource(2)}`]);
  const findings = findPrivate("f.md", "x\nby Jane Roe", { list: FIXTURE_LIST });
  assert.deepEqual(findings, [`f.md:2: matches private pattern ${fixtureSource(0)}`]);
  for (const f of findings) assert.doesNotMatch(f, /Jane|Roe|J\*/);
});

test("(?-i:...) makes a pattern case-sensitive", () => {
  const found = (text) => findListValues(text, FIXTURE_LIST).map((f) => f.kind);
  assert.deepEqual(found("ZAP!"), [`private pattern ${fixtureSource(3)}`]);
  assert.deepEqual(found("zap it, Zap"), []);
});

test("the handle is allowed only in its GitHub forms", () => {
  const ok = [
    "https://github.com/Octo99/LooseScrews/issues",
    "github.com/octo99",
    "12345+Octo99@users.noreply.github.com",
  ];
  for (const line of ok) assert.deepEqual(findListValues(line, FIXTURE_LIST), [], line);
  for (const line of ["made by Octo99", "octo99@example.org", "gitlab.com/Octo99/x"]) {
    assert.deepEqual(findListValues(line, FIXTURE_LIST).map((f) => f.kind), [HANDLE_KIND], line);
  }
  assert.deepEqual(findListValues("made by Octo99", FIXTURE_LIST, { handle: false }), []);
  assert.deepEqual(findListValues("Octo999", FIXTURE_LIST), []);
});

test("the public commit address is not the git email finding", () => {
  const email = FIXTURE_LIST.publicIdentity.email;
  assert.deepEqual(findPrivate("f.md", `mail ${email}`, { email, list: FIXTURE_LIST }), []);
});

/** A temp folder used as the home folder; removed after `body`. */
function withHome(body) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "private-home-"));
  try {
    body(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/** Writes `lines` to `file` (creating its folder). */
function write(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join("\n"));
}

/** Environment for git that ignores this machine's global and system config. */
const isolatedGit = (home) => ({ GIT_CONFIG_GLOBAL: path.join(home, "no-gitconfig"), GIT_CONFIG_NOSYSTEM: "1" });

test("both default pattern files are read; sources show the home folder as ~", () => {
  withHome((home) => {
    const common = path.join(home, ".config", "common", "private-patterns.txt");
    const repo = path.join(home, ".config", "loose-screws", "private-patterns.txt");
    write(common, ["# shared", "", "Jane Roe"]);
    write(repo, ["Quillfeather"]);
    const list = loadPrivateList(isolatedGit(home), home, home);
    assert.deepEqual(list.patterns.map((p) => p.source), ["~/.config/common/private-patterns.txt:3", "~/.config/loose-screws/private-patterns.txt:1"]);
    assert.deepEqual(list.sources, ["~/.config/common/private-patterns.txt", "~/.config/loose-screws/private-patterns.txt"]);
    assert.deepEqual(findPrivate("docs/x.md", "a\nb\nby jane roe", { list }), ["docs/x.md:3: matches private pattern ~/.config/common/private-patterns.txt:3"]);
    assert.equal(shownPath(path.join(home, "a", "b.txt"), home), "~/a/b.txt");
  });
});

test("pattern files: $LS_PRIVATE_PATTERNS, else the git config key (multi-valued), else the defaults", () => {
  withHome((home) => {
    const repo = path.join(home, "repo");
    fs.mkdirSync(repo);
    assert.equal(spawnSync("git", ["init", "--quiet"], { cwd: repo }).status, 0);
    const env = isolatedGit(home);
    const defaults = [path.join(home, ".config", "common", "private-patterns.txt"), path.join(home, ".config", "loose-screws", "private-patterns.txt")];
    assert.deepEqual(patternFiles(env, home, repo), defaults);
    for (const value of ["~/one.txt", path.join(home, "two.txt")]) {
      assert.equal(spawnSync("git", ["config", "--add", "privacy.patternsFile", value], { cwd: repo, env: { ...process.env, ...env } }).status, 0);
    }
    assert.deepEqual(patternFiles(env, home, repo), [path.join(home, "one.txt"), path.join(home, "two.txt")]);
    const a = path.join(home, "a.txt");
    const b = path.join(home, "b.txt");
    assert.deepEqual(patternFiles({ ...env, LS_PRIVATE_PATTERNS: [a, b].join(path.delimiter) }, home, repo), [a, b]);
    write(path.join(home, "one.txt"), ["Jane Roe"]);
    write(a, ["Quillfeather"]);
    assert.deepEqual(loadPrivateList(env, home, repo).patterns.map((p) => p.source), ["~/one.txt:1"]);
    const viaEnv = loadPrivateList({ ...env, LS_PRIVATE_PATTERNS: [a, b].join(path.delimiter) }, home, repo);
    assert.deepEqual(viaEnv.patterns.map((p) => p.source), ["~/a.txt:1"], "the missing file is skipped");
    assert.deepEqual(viaEnv.sources, ["~/a.txt"]);
  });
});

test("an invalid pattern line is an error naming file and line, not its text", () => {
  withHome((home) => {
    const file = path.join(home, "p.txt");
    write(file, ["Jane Roe", "Quill(feather"]);
    assert.throws(() => loadPatterns([file], home), (e) => {
      assert.equal(e.message, "~/p.txt:2: not a valid regular expression (flags giu)");
      assert.doesNotMatch(e.message, /Quill/);
      return true;
    });
  });
});

test("the public identity loads from $LS_PUBLIC_IDENTITY or the home folder; missing means no identity checks", () => {
  withHome((home) => {
    const env = { ...isolatedGit(home), LS_PRIVATE_PATTERNS: path.join(home, "none.txt") };
    const none = loadPrivateList(env, home, home);
    assert.deepEqual([none.patterns, none.handle, none.publicIdentity], [[], undefined, undefined]);
    write(path.join(home, ".config", "loose-screws", "public-identity.json"), [JSON.stringify(FIXTURE_IDENTITY)]);
    const list = loadPrivateList(env, home, home);
    assert.equal(list.handle, FIXTURE_IDENTITY.handle);
    assert.deepEqual(list.publicIdentity, FIXTURE_IDENTITY.publicIdentity);
    const fixture = writeFixture();
    try {
      const other = loadPrivateList({ ...env, ...fixture.env, LS_PUBLIC_IDENTITY: path.join(home, "missing.json") }, home, home);
      assert.equal(other.handle, undefined);
      assert.equal(other.patterns.length, 4);
      fs.writeFileSync(fixture.identityFile, "{ not json");
      assert.throws(() => loadPrivateList({ ...env, ...fixture.env }, home, home), /not valid JSON/);
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });
});
