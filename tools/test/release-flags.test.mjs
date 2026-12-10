// tools/lib/release-flags.mjs: release builds remap every local path to a neutral one and
// keep the rustflags already in effect. Paths are made up (C:\work\project, /home/dev/project).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  ENCODED_SEPARATOR,
  MSVC_PDB_FLAG,
  NEUTRAL,
  configRustflags,
  encodeRustflags,
  existingRustflags,
  mergeRustflags,
  readCargoConfig,
  releaseEnv,
  remapFlags,
  remapPairs,
  shippedArtifacts,
} from "../lib/release-flags.mjs";

const WIN = {
  repo: "C:\\work\\project",
  target: "C:\\work\\project\\target\\pkg",
  cargoHome: "D:\\tools\\cargo",
  rustupHome: "D:\\tools\\rustup",
  sysroot: "D:\\tools\\rustup\\toolchains\\stable-x86_64-pc-windows-msvc",
};
const NIX = {
  repo: "/home/dev/project",
  target: "/home/dev/project/target",
  cargoHome: "/home/dev/.cargo",
  rustupHome: "/home/dev/.rustup",
  sysroot: "/home/dev/.rustup/toolchains/stable-x86_64-unknown-linux-gnu",
};

test("every folder is remapped to its neutral prefix, the most specific last", () => {
  const pairs = remapPairs(NIX);
  assert.deepEqual(pairs.map(([, to]) => to).sort(), Object.values(NEUTRAL).sort());
  for (let i = 1; i < pairs.length; i++) assert.ok(pairs[i - 1][0].length <= pairs[i][0].length);
  const at = (from) => pairs.findIndex(([f]) => f === from);
  assert.ok(at(NIX.repo) < at(NIX.target), "the target folder inside the checkout wins");
  assert.ok(at(NIX.rustupHome) < at(NIX.sysroot), "the sysroot inside the rustup home wins");
});

test("Windows paths are remapped with both drive-letter cases, trailing separators dropped", () => {
  const pairs = remapPairs({ ...WIN, repo: "C:\\work\\project\\" });
  const froms = pairs.map(([f]) => f);
  assert.ok(froms.includes("C:\\work\\project") && froms.includes("c:\\work\\project"));
  assert.ok(froms.includes("d:\\tools\\cargo"));
  assert.equal(pairs.length, 10);
});

test("missing folders are skipped", () => {
  assert.deepEqual(remapPairs({ repo: "/home/dev/project", sysroot: "" }), [["/home/dev/project", NEUTRAL.repo]]);
});

test("flags: one remap flag per pair, the PDB flag only for MSVC", () => {
  const pairs = remapPairs(NIX);
  const flags = remapFlags(pairs);
  assert.equal(flags.length, pairs.length);
  assert.ok(flags.every((f) => f.startsWith("--remap-path-prefix=")));
  assert.ok(flags.includes(`--remap-path-prefix=${NIX.cargoHome}=${NEUTRAL.cargoHome}`));
  assert.equal(remapFlags(pairs, { msvc: true }).at(-1), MSVC_PDB_FLAG);
  assert.equal(encodeRustflags(["-Ca", "-Cb c"]), `-Ca${ENCODED_SEPARATOR}-Cb c`);
});

test("existing flags: CARGO_ENCODED_RUSTFLAGS, then RUSTFLAGS, then the target's, then build.rustflags", () => {
  const config = { "build.rustflags": ["-Cbuild"], "target.wasm32-unknown-unknown.rustflags": ["-Cwasm"] };
  const t = "wasm32-unknown-unknown";
  assert.deepEqual(existingRustflags({ CARGO_ENCODED_RUSTFLAGS: `-Ca${ENCODED_SEPARATOR}-Cb c`, RUSTFLAGS: "-Cx" }, config, t), ["-Ca", "-Cb c"]);
  assert.deepEqual(existingRustflags({ CARGO_ENCODED_RUSTFLAGS: "" }, config, t), []);
  assert.deepEqual(existingRustflags({ RUSTFLAGS: " -Cx  -Cy " }, config, t), ["-Cx", "-Cy"]);
  assert.deepEqual(existingRustflags({}, config, t), ["-Cwasm"]);
  assert.deepEqual(existingRustflags({ CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: "-Cenv" }, config, t), ["-Cwasm", "-Cenv"]);
  assert.deepEqual(existingRustflags({ CARGO_BUILD_RUSTFLAGS: "-Cmore" }, config, "x86_64-pc-windows-msvc"), ["-Cbuild", "-Cmore"]);
  assert.throws(() => existingRustflags({}, { "target.cfg(windows).rustflags": ["-Cx"] }, t), /RUSTFLAGS/);
});

test("the existing flags come first, ours after them (rustc applies the last matching remap)", () => {
  assert.deepEqual(mergeRustflags(["-Ca", "--remap-path-prefix=/x=/y"], ["--remap-path-prefix=/x=/y", "-Cb"]), ["-Ca", "--remap-path-prefix=/x=/y", "-Cb"]);
});

test("Cargo config: tables, dotted keys, multi-line arrays, strings and includes", () => {
  const text = [
    "# comment",
    'include = [{ path = "config.local.toml", optional = true }]',
    "[build]",
    "jobs = 4",
    'rustflags = ["-Ca", # first',
    "  '-Cb'",
    "]",
    "[target.wasm32-unknown-unknown]",
    'rustflags = "-Cw1 -Cw2"',
    "[target.'cfg(windows)']",
    'rustflags = ["-Cwin"]',
    'target.x86_64-unknown-linux-gnu.rustflags = ["-Clin\\u0031"]',
  ].join("\n");
  const c = readCargoConfig(text);
  assert.deepEqual(c["build.rustflags"], ["-Ca", "-Cb"]);
  assert.equal(c["target.wasm32-unknown-unknown.rustflags"], "-Cw1 -Cw2");
  assert.deepEqual(c["target.cfg(windows).rustflags"], ["-Cwin"]);
  assert.deepEqual(c["target.cfg(windows).target.x86_64-unknown-linux-gnu.rustflags"], ["-Clin1"]);
  assert.deepEqual(c.include, [{ path: "config.local.toml", optional: true }]);
});

test("config rustflags: files merge in order, an include before its includer, missing optional includes skipped", () => {
  const dir = path.resolve("/work/project/.cargo");
  const files = {
    [path.resolve("/home/dev/.cargo/config.toml")]: '[build]\nrustflags = ["-Chome"]\n',
    [path.join(dir, "config.toml")]: 'include = [{ path = "local.toml", optional = true }, { path = "gone.toml", optional = true }]\n[build]\nrustflags = ["-Crepo"]\n',
    [path.join(dir, "local.toml")]: '[build]\nrustflags = ["-Clocal"]\n',
  };
  const read = (f) => {
    if (!(f in files)) throw new Error("missing");
    return files[f];
  };
  const merged = configRustflags([path.resolve("/home/dev/.cargo/config.toml"), path.join(dir, "config.toml")], read);
  assert.deepEqual(merged["build.rustflags"], ["-Chome", "-Clocal", "-Crepo"]);
});

test("releaseEnv keeps the existing flags, appends the remaps and drops RUSTFLAGS", () => {
  const env = { RUSTFLAGS: "-Cforce-frame-pointers=yes", KEEP: "1" };
  const out = releaseEnv(env, { root: os.tmpdir(), target: "x86_64-pc-windows-msvc", folders: WIN });
  const flags = out.CARGO_ENCODED_RUSTFLAGS.split(ENCODED_SEPARATOR);
  assert.equal(flags[0], "-Cforce-frame-pointers=yes");
  assert.ok(flags.includes(`--remap-path-prefix=${WIN.target}=${NEUTRAL.target}`));
  assert.equal(flags.at(-1), MSVC_PDB_FLAG);
  assert.equal(out.RUSTFLAGS, undefined);
  assert.equal(out.KEEP, "1");
  assert.equal(env.RUSTFLAGS, "-Cforce-frame-pointers=yes", "the caller's environment is unchanged");
  const wasm = releaseEnv({ CARGO_ENCODED_RUSTFLAGS: "" }, { root: os.tmpdir(), target: "wasm32-unknown-unknown", folders: NIX });
  assert.ok(!wasm.CARGO_ENCODED_RUSTFLAGS.includes("PDBALTPATH"));
});

test("releaseEnv reads the Cargo config of the checkout when no flags are set in the environment", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-release-flags-"));
  try {
    fs.mkdirSync(path.join(root, ".cargo"));
    fs.writeFileSync(path.join(root, ".cargo", "config.toml"), '[target.wasm32-unknown-unknown]\nrustflags = ["--cfg", "getrandom_backend=\\"wasm_js\\""]\n');
    const out = releaseEnv({ CARGO_HOME: path.join(root, "no-cargo-home") }, { root, target: "wasm32-unknown-unknown", folders: NIX });
    const flags = out.CARGO_ENCODED_RUSTFLAGS.split(ENCODED_SEPARATOR);
    assert.deepEqual(flags.slice(0, 2), ["--cfg", 'getrandom_backend="wasm_js"']);
    assert.ok(flags.length > 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("shipped artifacts: executables and cdylibs of the checkout's crates only", () => {
  const root = path.resolve("/work/project");
  const m = (crate, extra) => ({ reason: "compiler-artifact", manifest_path: path.join(root, "crates", crate, "Cargo.toml"), target: { kind: ["lib"] }, filenames: [], executable: null, ...extra });
  const messages = [
    m("ls-server", { target: { kind: ["bin"] }, executable: "/t/release/ls-server.exe", filenames: ["/t/release/ls-server.exe", "/t/release/ls_server.pdb"] }),
    m("ls-wasm", { target: { kind: ["cdylib", "rlib"] }, filenames: ["/t/ls_wasm.wasm", "/t/libls_wasm.rlib"] }),
    m("ls-sim", { filenames: ["/t/libls_sim.rlib"] }),
    { reason: "compiler-artifact", manifest_path: path.resolve("/home/dev/.cargo/registry/x/Cargo.toml"), target: { kind: ["bin"] }, executable: "/t/dep.exe", filenames: [] },
    { reason: "build-finished", success: true },
  ];
  assert.deepEqual(shippedArtifacts(messages, root), ["/t/release/ls-server.exe", "/t/ls_wasm.wasm"]);
});
