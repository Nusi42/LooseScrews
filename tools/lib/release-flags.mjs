// Release builds that do not reveal the machine they were built on
// (docs/adr/0006-release-privacy.md). rustc writes source paths into what it builds:
// panic locations, `file!()`, debug info. A release build remaps every local prefix to a
// neutral one with `--remap-path-prefix`, passed through CARGO_ENCODED_RUSTFLAGS, and keeps
// the flags already in effect (CARGO_ENCODED_RUSTFLAGS, RUSTFLAGS, or the rustflags of the
// Cargo config files and their CARGO_* environment twins). On MSVC targets the linker's
// PDB path is cut to the file name (/PDBALTPATH). After the build, every shipped artifact
// goes through the release scanner (tools/lib/release-scan.mjs).
//   releaseEnv(env, opts)          the environment for a release cargo run
//   cargoRelease(args, opts)       `cargo build --release <args>` with it, then scans the artifacts
// Tests: tools/test/release-flags.test.mjs.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { assertClean } from "./release-scan.mjs";
import { REPO_ROOT } from "./work-folder.mjs";

/** CARGO_ENCODED_RUSTFLAGS separates flags with this character (ASCII unit separator). */
export const ENCODED_SEPARATOR = "\x1f";

/** The neutral prefix each local folder is remapped to. */
export const NEUTRAL = {
  repo: "/loose-screws",
  target: "/loose-screws/target",
  cargoHome: "/cargo",
  rustupHome: "/rustup",
  sysroot: "/rustup/toolchain",
};

/** The MSVC linker writes the PDB's full path into the executable; this keeps only its name. */
export const MSVC_PDB_FLAG = "-Clink-arg=/PDBALTPATH:%_PDB%";

/** `-C` flags never come from us twice; the same remap pair is harmless but noisy. */
function unique(list) {
  return [...new Set(list)];
}

/**
 * The remap pairs [from, to] for the given local folders (`{ repo, target, cargoHome,
 * rustupHome, sysroot }`, missing ones skipped), ordered by the length of `from`, shortest
 * first: rustc applies the last matching `--remap-path-prefix`, so the most specific folder
 * wins. A Windows path is also given with the other drive-letter case.
 */
export function remapPairs(folders) {
  const pairs = [];
  for (const [key, to] of Object.entries(NEUTRAL)) {
    const from = folders[key];
    if (!from) continue;
    const clean = from.replace(/[\\/]+$/, "");
    if (clean === "") continue;
    pairs.push([clean, to]);
    const drive = /^([A-Za-z]):/.exec(clean);
    if (drive) {
      const other = drive[1] === drive[1].toUpperCase() ? drive[1].toLowerCase() : drive[1].toUpperCase();
      pairs.push([other + clean.slice(1), to]);
    }
  }
  const seen = new Set();
  return pairs
    .filter(([from]) => !seen.has(from) && seen.add(from))
    .sort((a, b) => a[0].length - b[0].length);
}

/** The rustc flags for `pairs` (see remapPairs) and the build target. */
export function remapFlags(pairs, { msvc = false } = {}) {
  const flags = pairs.map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  if (msvc) flags.push(MSVC_PDB_FLAG);
  return flags;
}

/** CARGO_ENCODED_RUSTFLAGS for `flags`. */
export function encodeRustflags(flags) {
  return flags.join(ENCODED_SEPARATOR);
}

// ---- The flags already in effect -------------------------------------------------------

/** Splits a TOML basic or literal string at `text[i]`; returns [value, next index]. */
function tomlString(text, i) {
  const quote = text[i];
  let out = "";
  let j = i + 1;
  if (quote === "'") {
    const end = text.indexOf("'", j);
    if (end < 0) throw new Error("unterminated TOML string");
    return [text.slice(j, end), end + 1];
  }
  for (; j < text.length; j++) {
    const c = text[j];
    if (c === '"') return [out, j + 1];
    if (c === "\\") {
      const n = text[++j];
      const simple = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", b: "\b", f: "\f" };
      if (n in simple) out += simple[n];
      else if (n === "u" || n === "U") {
        const len = n === "u" ? 4 : 8;
        out += String.fromCodePoint(parseInt(text.slice(j + 1, j + 1 + len), 16));
        j += len;
      } else throw new Error(`unknown TOML escape \\${n}`);
    } else out += c;
  }
  throw new Error("unterminated TOML string");
}

/** Parses the TOML value at `text[i]` (strings, arrays, inline tables, bare words); returns [value, next index]. */
function tomlValue(text, i) {
  const skip = (k) => {
    while (k < text.length) {
      if (/\s|,/.test(text[k])) k++;
      else if (text[k] === "#") while (k < text.length && text[k] !== "\n") k++;
      else break;
    }
    return k;
  };
  i = skip(i);
  const c = text[i];
  if (c === '"' || c === "'") return tomlString(text, i);
  if (c === "[" || c === "{") {
    const close = c === "[" ? "]" : "}";
    const out = c === "[" ? [] : {};
    i = skip(i + 1);
    while (text[i] !== close) {
      if (i >= text.length) throw new Error("unterminated TOML array or table");
      if (c === "[") {
        const [v, n] = tomlValue(text, i);
        out.push(v);
        i = skip(n);
      } else {
        const m = /^\s*([\w-]+|"[^"]*"|'[^']*')\s*=/.exec(text.slice(i));
        if (!m) throw new Error("bad TOML inline table");
        const [v, n] = tomlValue(text, i + m[0].length);
        out[m[1].replace(/^["']|["']$/g, "")] = v;
        i = skip(n);
      }
    }
    return [out, i + 1];
  }
  const m = /^[^\s,\]}#]+/.exec(text.slice(i));
  if (!m) throw new Error("bad TOML value");
  return [m[0] === "true" ? true : m[0] === "false" ? false : m[0], i + m[0].length];
}

/** Splits a dotted TOML key (`target.'cfg(windows)'.rustflags`) into its parts. */
function keyParts(key) {
  const parts = [];
  for (const m of key.matchAll(/\s*("([^"]*)"|'([^']*)'|[^.\s]+)\s*(?:\.|$)/g)) parts.push(m[2] ?? m[3] ?? m[1]);
  return parts;
}

/**
 * The keys of a Cargo config file this module needs, flat: { "build.rustflags": [...],
 * "target.<t>.rustflags": [...], include: [...] }. A small TOML reader: tables, dotted keys,
 * strings, arrays and inline tables (Cargo config files need no more).
 */
export function readCargoConfig(text) {
  const out = {};
  let table = [];
  let i = 0;
  while (i < text.length) {
    const line = /^[^\n]*/.exec(text.slice(i))[0];
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      i += line.length + 1;
      continue;
    }
    const header = /^\[\[?([^\]]+)\]\]?/.exec(trimmed);
    if (header) {
      table = keyParts(header[1]);
      i += line.length + 1;
      continue;
    }
    const eq = /^\s*((?:"[^"]*"|'[^']*'|[^=\s"'])+?)\s*=/.exec(line);
    if (!eq) throw new Error(`bad Cargo config line: ${trimmed.slice(0, 40)}`);
    const [value, next] = tomlValue(text, i + eq[0].length);
    out[[...table, ...keyParts(eq[1])].join(".")] = value;
    i = next;
    const rest = /^[^\n]*/.exec(text.slice(i))[0];
    i += rest.length + 1;
  }
  return out;
}

/** A rustflags value (array, or a string split at whitespace) as a list. */
function flagList(value) {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") return value.split(/\s+/).filter(Boolean);
  return [];
}

/** The `include` entries of a config as file paths relative to `dir`, with their optional flag. */
function includes(value, dir) {
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return list.map((e) => (typeof e === "string" ? { file: path.resolve(dir, e), optional: false } : { file: path.resolve(dir, e.path), optional: Boolean(e.optional) }));
}

/**
 * The Cargo config files in effect for a run in `cwd`, lowest precedence first: the
 * Cargo home's, then from the file-system root down to `cwd`; a file's includes come
 * just before it (the including file wins).
 */
export function cargoConfigFiles(cwd, cargoHome) {
  const dirs = [];
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    dirs.unshift(path.join(d, ".cargo"));
    if (path.dirname(d) === d) break;
  }
  const homeDir = path.resolve(cargoHome);
  const ordered = [homeDir, ...dirs.filter((d) => path.resolve(d) !== homeDir)];
  const files = [];
  for (const dir of ordered) {
    for (const name of ["config.toml", "config"]) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) {
        files.push(file);
        break;
      }
    }
  }
  return files;
}

/** The merged rustflags keys of `files` (see cargoConfigFiles), includes resolved. */
export function configRustflags(files, read = (f) => fs.readFileSync(f, "utf8")) {
  const merged = {};
  const visit = (file, optional) => {
    let text;
    try {
      text = read(file);
    } catch (e) {
      if (optional) return;
      throw e;
    }
    const config = readCargoConfig(text);
    for (const inc of includes(config.include, path.dirname(file))) visit(inc.file, inc.optional);
    for (const [key, value] of Object.entries(config)) {
      if (key === "build.rustflags" || /^target\..+\.rustflags$/.test(key)) merged[key] = [...(merged[key] ?? []), ...flagList(value)];
    }
  };
  for (const file of files) visit(file, false);
  return merged;
}

/** The environment-variable form of a target triple (CARGO_TARGET_<TRIPLE>_RUSTFLAGS). */
function envTriple(triple) {
  return triple.toUpperCase().replace(/[-.]/g, "_");
}

/**
 * The rustflags Cargo would use for `target` without us, in its order of precedence:
 * CARGO_ENCODED_RUSTFLAGS, RUSTFLAGS, the target's rustflags (config and
 * CARGO_TARGET_<TRIPLE>_RUSTFLAGS), build.rustflags (config and CARGO_BUILD_RUSTFLAGS).
 * `config` is configRustflags' result. Throws on `target.'cfg(...)'.rustflags`: whether
 * they apply needs rustc's cfg evaluation, so they belong in RUSTFLAGS for a release build.
 */
export function existingRustflags(env, config, target) {
  if (env.CARGO_ENCODED_RUSTFLAGS !== undefined) return env.CARGO_ENCODED_RUSTFLAGS === "" ? [] : env.CARGO_ENCODED_RUSTFLAGS.split(ENCODED_SEPARATOR);
  if (env.RUSTFLAGS !== undefined) return flagList(env.RUSTFLAGS);
  const cfg = Object.keys(config).filter((k) => /^target\.cfg\(/.test(k));
  if (cfg.length) throw new Error(`release builds cannot evaluate ${cfg.join(", ")} in the Cargo config: set those flags in RUSTFLAGS instead`);
  const targetFlags = [...(config[`target.${target}.rustflags`] ?? []), ...flagList(env[`CARGO_TARGET_${envTriple(target)}_RUSTFLAGS`])];
  if (targetFlags.length) return targetFlags;
  return [...(config["build.rustflags"] ?? []), ...flagList(env.CARGO_BUILD_RUSTFLAGS)];
}

/** The flags after merging: the existing ones first, then ours (later remap flags win). */
export function mergeRustflags(existing, ours) {
  return unique([...existing, ...ours]);
}

// ---- This machine ----------------------------------------------------------------------

function capture(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/** The Cargo home (CARGO_HOME or ~/.cargo). */
export function cargoHome(env = process.env) {
  return env.CARGO_HOME ? path.resolve(env.CARGO_HOME) : path.join(os.homedir(), ".cargo");
}

/** The rustup home (RUSTUP_HOME or ~/.rustup). */
export function rustupHome(env = process.env) {
  return env.RUSTUP_HOME ? path.resolve(env.RUSTUP_HOME) : path.join(os.homedir(), ".rustup");
}

/** The Cargo target folder for runs in `root` (CARGO_TARGET_DIR resolved against it, else root/target). */
export function targetDir(root = REPO_ROOT, env = process.env) {
  return env.CARGO_TARGET_DIR ? path.resolve(root, env.CARGO_TARGET_DIR) : path.join(root, "target");
}

/** The toolchain's sysroot (`rustc --print sysroot`, run in `root` so rust-toolchain.toml applies). */
export function sysroot(root = REPO_ROOT) {
  return capture("rustc", ["--print", "sysroot"], root);
}

/** The host triple (`rustc -vV`). */
export function hostTriple(root = REPO_ROOT) {
  return /^host: (\S+)$/m.exec(capture("rustc", ["-vV"], root))?.[1] ?? "";
}

/** The local folders a release build remaps (see remapPairs). */
export function localFolders(root = REPO_ROOT, env = process.env) {
  return { repo: root, target: targetDir(root, env), cargoHome: cargoHome(env), rustupHome: rustupHome(env), sysroot: sysroot(root) };
}

/** The `--target` of cargo arguments, else the host triple. */
export function buildTarget(args, root = REPO_ROOT) {
  const i = args.indexOf("--target");
  if (i >= 0 && args[i + 1]) return args[i + 1];
  const eq = args.find((a) => a.startsWith("--target="));
  return eq ? eq.slice("--target=".length) : hostTriple(root);
}

/**
 * The environment for a release cargo run in `root` for `target`: `env` with
 * CARGO_ENCODED_RUSTFLAGS set to the existing flags plus the remap flags, RUSTFLAGS removed
 * (CARGO_ENCODED_RUSTFLAGS wins anyway; dropping it avoids confusion).
 */
export function releaseEnv(env = process.env, { root = REPO_ROOT, target = hostTriple(root), folders = localFolders(root, env) } = {}) {
  const fromEnv = env.CARGO_ENCODED_RUSTFLAGS !== undefined || env.RUSTFLAGS !== undefined;
  const existing = existingRustflags(env, fromEnv ? {} : configRustflags(cargoConfigFiles(root, cargoHome(env))), target);
  const ours = remapFlags(remapPairs(folders), { msvc: target.endsWith("-windows-msvc") });
  const out = { ...env, CARGO_ENCODED_RUSTFLAGS: encodeRustflags(mergeRustflags(existing, ours)) };
  delete out.RUSTFLAGS;
  return out;
}

/** Shipped files among a cargo JSON message's artifacts: executables and cdylibs of workspace crates. */
export function shippedArtifacts(messages, root = REPO_ROOT) {
  const out = [];
  const inRepo = (p) => !path.relative(root, p).startsWith("..");
  for (const m of messages) {
    if (m.reason !== "compiler-artifact" || !m.manifest_path || !inRepo(m.manifest_path)) continue;
    if (m.executable) out.push(m.executable);
    if (m.target?.kind?.includes("cdylib")) out.push(...m.filenames.filter((f) => /\.(wasm|dll|so|dylib)$/.test(f)));
  }
  return unique(out);
}

/**
 * Runs `cargo build --release <args>` in `root` with the release environment, then scans
 * the shipped artifacts; exits the process on a failed build or a finding. Returns the
 * artifact paths.
 */
export function cargoRelease(args, { root = REPO_ROOT, env = process.env, label = "cargo release build" } = {}) {
  const cargoArgs = ["build", "--release", "--message-format=json-render-diagnostics", ...args];
  const buildEnv = releaseEnv(env, { root, target: buildTarget(args, root) });
  console.log(`> cargo ${["build", "--release", ...args].join(" ")}   (release flags: paths remapped)`);
  const r = spawnSync("cargo", cargoArgs, { cwd: root, env: buildEnv, stdio: ["inherit", "pipe", "inherit"], encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error) {
    console.error(`${label}: could not run cargo: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status ?? 1);
  const messages = r.stdout.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  const artifacts = shippedArtifacts(messages, root);
  assertClean(artifacts, label);
  return artifacts;
}
