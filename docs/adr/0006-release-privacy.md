# ADR 0006: Shipped files do not reveal the build machine

Status: accepted · 2026-12-10 · extends [ADR 0002](0002-public-repository.md)

## Context

ADR 0002 keeps private information out of tracked files and commit messages. What the project
ships is a second channel: compilers write the paths of the sources they compile into their
output. A plain `cargo build --release` of `ls-server` held several hundred absolute paths into
the Cargo registry (`<cargo home>/registry/src/...`, from the panic locations of dependencies)
and into the toolchain's sysroot; the release WASM held a few dozen. Each of them names the home
folder and with it the builder's OS user name. A JS bundle with source maps would add the
checkout path. Shipped means anything a user can download: binaries, WASM, JS and CSS bundles,
source maps, archives, installers, release notes, deployment artifacts and web deployments.
Today that is the WASM package and web bundle (`web/dist`) and the release binaries
(`ls-server`, `ls-directory`); milestone 5 adds the Windows desktop app and the deployment
artifacts.

Care does not scale: a new dependency, a source map or a debug-info setting brings paths back
without anyone noticing. The rule has to be enforced by the build itself.

## Decisions

- **Forbidden in shipped files:** the builder's home folder and user name, the checkout path
  (and the master checkout it came from), cloud-sync folder names, the Cargo home (registry
  sources), the rustup home and the toolchain sysroot, target and temp folders, and anything a
  private pattern matches (the pattern files of ADR 0002, searched as regular expressions over
  the bytes decoded as UTF-8 and as UTF-16LE at both byte alignments; a finding names the
  pattern's file and line, never the value). Allowed: the public GitHub account name and the repository URL.
- **Remap at build time.** Every Rust build of shipped output runs with
  `--remap-path-prefix=<from>=<neutral>` for the checkout (`/loose-screws`), the target folder
  (`/loose-screws/target`), the Cargo home (`/cargo`), the rustup home (`/rustup`) and the
  sysroot (`/rustup/toolchain`), most specific folder last (rustc applies the last matching
  flag); Windows paths also with the other drive-letter case. On MSVC targets
  `-Clink-arg=/PDBALTPATH:%_PDB%` keeps only the PDB's file name in an executable built with
  debug info. One module computes the flags: `tools/lib/release-flags.mjs`. They travel in
  `CARGO_ENCODED_RUSTFLAGS`, after the flags already in effect, which it reads in Cargo's order
  of precedence (`CARGO_ENCODED_RUSTFLAGS`, `RUSTFLAGS`, the target's `rustflags` in the Cargo
  config files and `CARGO_TARGET_<TRIPLE>_RUSTFLAGS`, `build.rustflags` and
  `CARGO_BUILD_RUSTFLAGS`), because setting the variable replaces them all.
  `target.'cfg(...)'.rustflags` would need rustc's cfg evaluation: a release build refuses them
  and asks for `RUSTFLAGS`. No absolute path is ever committed; they are computed per run.
- **No source maps in the web bundle** (`build.sourcemap: false` in `web/vite.config.ts`).
- **Scan every shipped output.** `tools/lib/release-scan.mjs` reads every file byte for byte
  and searches it in UTF-8 and UTF-16LE for this machine's values (paths without their drive
  letter, case-insensitively, with either separator and the doubled backslash of JS and JSON
  strings), unpacks zip archives (nested ones too) and gzip streams with `node:zlib`, and treats
  an archive entry it cannot read (encrypted, zip64, unknown method) as a finding. A finding
  names the file, the offset, the encoding and the kind of value, never the value. Every build
  of shipped output runs it and fails on a finding:
  - `node tools/release-build.mjs <cargo args>`: `cargo build --release` with the flags, then
    the scan of the executables and cdylibs of the checkout's crates it produced;
  - `web/scripts/build-wasm.mjs` (release profile): the same build for `ls-wasm`, then the scan
    of the wasm-bindgen package;
  - `npm run build` in `web/`: `vite build`, then `node tools/scan-release.mjs dist`.
  `node tools/scan-release.mjs <file-or-folder>...` scans anything else (an archive, an
  installer, a deployment folder) by hand.
- **User-name rule.** A user name of four or more characters that is not generic matches as a
  whole word; a shorter one, or a generic one (the placeholders of `tools/check-private.mjs`
  plus build-machine defaults such as `admin`, `root`, `runner`), matches only as a path
  segment, because as a word it also appears in ordinary code and text. A path with fewer than
  two segments below its root (`/tmp`) is not searched for the same reason; the home folder
  covers the temp folder on Windows.
- **Releases.** The first release, and milestone 5's desktop app and deployment artifacts, are
  built through these commands; their packaging steps (the installer, the archive, the
  deployment folder) end with the scanner over the finished package. The release checklist is
  in [the developer guide](../dev-guide.md#release-builds).

## Consequences

- The full check (`tools/ci.*`) builds the release WASM and the release server binaries through
  the new path, so every run proves the scan is clean on the machine that runs it.
- Release builds use other rustflags than `cargo test --release` and plain release builds in
  the same target folder, so Cargo rebuilds what they share when one follows the other.
- A builder whose checkout, Cargo home or temp folder sits somewhere new is covered without
  configuration; the repository's pattern file adds machine-specific names (sync folders).
- A dependency that writes its own manifest folder (`env!("CARGO_MANIFEST_DIR")`) into
  non-test code is not remapped by rustc; the scan finds it and the build fails until it is
  dealt with. The workspace's own uses are all in tests.

## Alternatives considered

- **`trim-paths` (Cargo's `-Ztrim-paths`):** does the remapping in Cargo itself, but is still
  unstable; the project builds on stable. The flag module can switch to it once it is stable.
- **Remap by hand per command:** every new build command would need to repeat it; one module and
  a scan that fails the build cannot be forgotten.
- **Scan only at publication time:** a finding would show up at the last moment; scanning in
  every build of shipped output, the full check included, shows it in the change that causes it.
- **A zip library from npm:** a dependency for a few dozen lines of central-directory reading;
  `node:zlib` inflates the entries.
