// Checkout roles and work-folder names (docs/adr/0001).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_PREFIX, branchOf, checkoutRole, claudeLocalSettings, cleanWorkFolder, envValue, folderOf, folderPrefix, isMaster,
  masterCargoConfig, masterRefusal, MASTER_RUSTC_WRAPPER, parseFolderNumber, unsavedCommits, withEnvValue, workFolderNumber,
} from "../lib/work-folder.mjs";
import { git, tempRepo } from "./git-fixture.mjs";

function checkout(envLocal) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "role-"));
  if (envLocal !== undefined) fs.writeFileSync(path.join(dir, ".env.local"), envLocal);
  return dir;
}

test("the role comes from .env.local; the environment variable overrides it", () => {
  const master = checkout("# local\nLS_CHECKOUT_ROLE=master\n");
  const plain = checkout();
  assert.equal(checkoutRole(master, {}), "master");
  assert.ok(isMaster(master, {}));
  assert.ok(!isMaster(plain, {}));
  assert.ok(!isMaster(checkout("OTHER=1\n"), {}));
  assert.ok(!isMaster(master, { LS_CHECKOUT_ROLE: "work" }));
  assert.ok(isMaster(plain, { LS_CHECKOUT_ROLE: "master" }));
  assert.ok(isMaster(checkout('LS_CHECKOUT_ROLE="master"\r\n'), {}));
});

test("the refusal is neutral and only in the master", () => {
  const msg = masterRefusal(checkout("LS_CHECKOUT_ROLE=master\n"), "npm run dev", {});
  assert.match(msg, /npm run dev: refused/);
  assert.match(msg, /<work root>\/loosescrews\.win1 \(branch WIN1/);
  assert.doesNotMatch(`${msg}\n${MASTER_RUSTC_WRAPPER}`, /master|users|home/i);
  assert.equal(masterRefusal(checkout(), "x", {}), undefined);
});

test(".env.local values are read and replaced in place", () => {
  assert.equal(envValue("A=1\nexport B = 'two'\nC=3 # note\n", "B"), "two");
  assert.equal(envValue("C=3 # note", "C"), "3");
  assert.equal(envValue("A=1", "B"), undefined);
  assert.equal(withEnvValue("", "K", "v"), "K=v\n");
  assert.equal(withEnvValue("A=1\nK=old\n", "K", "v"), "A=1\nK=v\n");
  assert.equal(withEnvValue("A=1", "K", "v"), "A=1\nK=v\n");
});

test("the folder prefix comes from the checkout's name", () => {
  assert.equal(folderPrefix(path.join("w", "oldname.win1")), "oldname");
  assert.equal(folderPrefix(path.join("w", "loosescrews.win12")), "loosescrews");
  assert.equal(folderPrefix(path.join("w", "LooseScrews")), DEFAULT_PREFIX);
  assert.equal(workFolderNumber("oldname.win10", "oldname"), 10);
  assert.equal(workFolderNumber("other.win1", "oldname"), undefined);
  assert.equal(workFolderNumber("oldname.master-backup", "oldname"), undefined);
});

test("names and numbers", () => {
  assert.equal(branchOf(3), "WIN3");
  assert.equal(folderOf(3), "loosescrews.win3");
  assert.equal(folderOf(3, "x"), "x.win3");
  assert.equal(parseFolderNumber("12"), 12);
  for (const bad of ["0", "100", "x", undefined]) assert.throws(() => parseFolderNumber(bad));
});

test("master cargo config and local Claude settings", () => {
  assert.match(masterCargoConfig(".cargo\\refuse-build.cmd"), /rustc-wrapper = "\.cargo\/refuse-build\.cmd"/);
  const s = JSON.parse(claudeLocalSettings("C:\\w\\loosescrews.win2"));
  assert.equal(s.autoMemoryDirectory, "C:/w/loosescrews.win2/.claude/memory");
});

test("guard-master marks a checkout as the master and turns its hooks on", () => {
  const master = tempRepo();
  const script = fileURLToPath(new URL("../work-folders.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [script, "guard-master", master], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(isMaster(master, {}));
  assert.equal(git(master, ["config", "--local", "core.hooksPath"]), ".githooks");
  assert.match(fs.readFileSync(path.join(master, ".cargo", "config.local.toml"), "utf8"), /rustc-wrapper/);
  fs.rmSync(master, { recursive: true, force: true });
});

test("clean resets an idle work folder to main and keeps local settings and node_modules", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clean-"));
  const id = ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "core.hooksPath=no-hooks"];
  const commit = (repo, file, message) => {
    fs.writeFileSync(path.join(repo, file), `${message}\n`);
    git(repo, ["add", file]);
    git(repo, [...id, "commit", "-q", "-m", message]);
  };
  const master = path.join(dir, "master");
  fs.mkdirSync(master);
  git(master, ["init", "-q", "-b", "main"]);
  commit(master, "a.txt", "start");
  const work = path.join(dir, "loosescrews.win2");
  git(dir, ["clone", "-q", master, work]);
  git(work, ["switch", "-q", "-c", "WIN2"]);
  fs.writeFileSync(path.join(work, ".git", "info", "exclude"), ".env.local\n.claude/\ntarget/\nnode_modules/\n*.log\n");
  const kept = [".env.local", path.join(".claude", "settings.local.json"), path.join("web", "node_modules", "x.js")];
  for (const file of [...kept, path.join("target", "pkg", "x.rlib"), "ci.log"]) {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), "x\n");
  }
  const head = () => git(work, ["rev-parse", "HEAD"]);
  const refused = (branch, reason) => {
    const before = [head(), fs.readdirSync(work).sort()];
    assert.throws(() => cleanWorkFolder(work, branch), reason);
    assert.deepEqual([head(), fs.readdirSync(work).sort()], before);
  };

  refused("WIN3", /is on WIN2, not WIN3/);
  fs.writeFileSync(path.join(work, "new.txt"), "new\n");
  refused("WIN2", /uncommitted changes/);
  fs.rmSync(path.join(work, "new.txt"));
  commit(work, "b.txt", "package");
  refused("WIN2", /commits neither in main nor pushed/);
  assert.equal(unsavedCommits(work, "WIN2").length, 1);

  // Pushed: the master keeps the branch, so the folder may go back to main.
  git(work, ["push", "-q", "origin", "WIN2"]);
  const pushed = head();
  cleanWorkFolder(work, "WIN2");
  assert.equal(head(), git(master, ["rev-parse", "main"]));
  assert.equal(git(master, ["rev-parse", "WIN2"]), pushed);
  assert.ok(!fs.existsSync(path.join(work, "target")));
  assert.ok(!fs.existsSync(path.join(work, "ci.log")));
  for (const file of kept) assert.ok(fs.existsSync(path.join(work, file)), file);

  // Not pushed, but its change reached main as another commit (a rebase): integrated.
  commit(work, "c.txt", "next package");
  refused("WIN2", /commits neither in main nor pushed/);
  commit(master, "c.txt", "next package");
  cleanWorkFolder(work, "WIN2");
  assert.equal(head(), git(master, ["rev-parse", "main"]));
  assert.deepEqual(unsavedCommits(work, "WIN2"), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
