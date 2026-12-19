# Loose Screws — Implementation Plan

Status: Milestones 1 to 4 done (M1: [section 5.1](#51-milestone-1-status)); the current milestone is M5, see [§8 Milestones](#8-milestones) and the [open items](#open-items) · Source design: [design/game-design-doc.md](design/game-design-doc.md) · Developer docs: [README.md](README.md)

Milestone 1 proves the three riskiest parts of the design before anything else is built:

1. **Terrain:** voxel SDF chunks meshed fast enough to regenerate after explosions within a frame budget.
2. **Determinism:** the same share code builds a bit-identical world natively (server) and in WASM (browser).
3. **Netcode:** 8 players flying 6DOF in tunnels with an authoritative 60 Hz server, client prediction and interpolation.

Everything else in the design (full arsenal, ship types, comedy director, other modes, Tauri, lobby) follows in later milestones listed at the end.

## 1. Milestone 1 scope

| Area | In scope | Out of scope (later) |
| --- | --- | --- |
| Ship | One ship type (Tinker): hull, energy, boost, scrap, overdrive gamble, per-axis thrust cap, horizon assist | Skitter, Hauler, Tug; gadgets |
| Weapons | Scrap Laser (energy), Rivet Gun (kinetic, fires scrap), Bolt Rocket (ordnance, craters), Paint Thrower (special, needed for Paint the Void) | Rest of arsenal, Tectonic Charge, specials |
| World | Seeded SDF generator with Enclosure and Density active (other five sliders encoded but inert), 32³ chunks, surface-nets mesher then dual contouring, sphere-subtract terrain edits, paint layer | Gravity wells, palette, instability collapses, debris physics |
| Share codes | seed + all 7 sliders + generator version + checksum: 26 Crockford base32 symbols, printed as `LSxx-xxxx-…` (34 chars) | Rule set codes |
| Match rules | Data-driven weapon definitions and one rule set format (availability, loadout, pickups, friendly fire), loaded from `data/` | Rule set editor UI, live balance list |
| Mode | Paint the Void, 2 teams, up to 8 players, one server process | All other modes |
| Networking | Authoritative server, 60 Hz tick, 30 Hz snapshots, quantized ship state (~18 B), input commands, prediction + reconciliation, 100 ms interpolation, lag-compensated hits; WebSocket transport first, WebTransport second | Tauri UDP, lobby service, regions (the WebRTC fallback was dropped in M5 planning) |
| Client | Browser, TypeScript + Vite, thin WebGPU renderer, pointer-lock 6DOF controls, HUD (hull, energy, boost, scrap, ammo, team paint %), share-code entry | Audio, cosmetics (the WebGL2 fallback was dropped in M5 planning: WebGPU only) |
| Tooling | Headless bots for load tests, determinism cross-check native vs WASM, CI script | Deployment |

## 2. Repository layout

```
Cargo.toml              Rust workspace (members pre-declared)
crates/
  ls-math/              Deterministic math: Vec3, Quat, fixed tick time, SplitMix64/PCG RNG, libm wrappers
  ls-worldgen/          Sliders, share codes, SDF generator, chunk store, meshers, terrain edits, paint layer
  ls-sim/               Game simulation: ship, weapons, projectiles, collisions, rule sets, Paint the Void
  ls-net/               Wire protocol, quantization, snapshots and deltas, transport trait
  ls-game/              Shared glue (no I/O): terrain adapter, match setup, sim/net conversions, client prediction and interpolation, server Room with lag compensation
  ls-server/            Native authoritative server binary (tokio), WebSocket + WebTransport
  ls-wasm/              wasm-bindgen bindings for the browser: worldgen, meshing, prediction
  ls-bots/              Headless bot clients for load and soak tests
data/
  weapons/*.ron         One file per weapon, all stats data-driven
  rulesets/*.ron        Default rule set per mode
web/                    Browser client (TypeScript, Vite, WebGPU)
tools/                  Scripts: determinism check, CI, dev server helpers
docs/                   Developer documentation (design, architecture, plans, ADRs)
userDocs/               Player-facing manuals and hosting guides
```

## 3. Key technical decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Language | Rust only for core, server and WASM | Decided in the design doc |
| Floating point | `f32` with only IEEE-exact ops (`+ - * / sqrt`) in deterministic code; transcendental functions via the pure-Rust `libm` crate; no `mul_add`, no fast-math | Bit-identical results on x86_64 and wasm32 |
| RNG | SplitMix64 for seeding, PCG32 streams per subsystem | Portable and reproducible |
| Noise | Own integer-hashed gradient noise in `ls-worldgen` | No dependency whose output could change between versions |
| Mesher | Surface nets first (fast, simple), then dual contouring with QEF for sharp mine edges | Get a working pipeline early, then sharpen |
| Terrain edits | Parametric ops (`SubtractSphere { center, radius }`, `Paint { center, radius, team }`), applied in tick order, logged | ~16 B per edit on the wire; late joiners replay the log |
| Data format | RON for weapons and rule sets, `serde` everywhere | Readable, diff-friendly, supports enums |
| Server runtime | tokio; sim runs on a fixed-step thread, I/O on async tasks | Keeps the tick independent of network jitter |
| Transport | `Transport` trait; WebSocket (`tokio-tungstenite`) first, then WebTransport (`wtransport`) with a self-signed cert and `serverCertificateHashes` | WebSocket unblocks integration; WebTransport is the target |
| Wire encoding | Hand-written bit packing in `ls-net` (no generic serializer on the hot path) | Hits the 18 B ship-state budget |
| WASM toolchain | `wasm-bindgen` CLI 0.2.129 (installed), crate pinned to the same version; no wasm-pack | Matches the local toolchain |
| Web client | TypeScript strict, Vite, plain WebGPU with a small custom renderer | Design recommends WebGPU; no engine lock-in |
| Package manager | npm | pnpm is not installed |

### Determinism rules (enforced by review and tests)

- Deterministic crates (`ls-math`, `ls-worldgen`, `ls-sim`) never call `f32::sin/cos/tan/exp/ln/powf/atan2` directly; they use `ls_math::det::*` (backed by `libm`).
- No `HashMap` iteration order in simulation or generation output; use `BTreeMap` or sorted vectors.
- No wall-clock time, threads, or platform RNG inside deterministic code; time is a tick counter.
- Golden-hash tests: a fixed list of share codes produces SDF and mesh hashes that must match between native tests and the WASM build run under Node.

## 4. Module specifications and acceptance criteria

### 4.1 ls-math
- `Vec3`, `Quat` (normalize, mul, rotate, from axis-angle, slerp), `Aabb`, fixed-step `Tick(u64)` with `DT = 1/60`.
- `det` module: `sin, cos, atan2, sqrt, exp, powf, floor` via `libm`.
- `rng`: `SplitMix64`, `Pcg32` with `stream(u64)`.
- **Done when:** unit tests pass on native and wasm32 (`cargo test`, plus build for `wasm32-unknown-unknown`).

### 4.2 ls-worldgen
- `Sliders { enclosure, density, verticality, gravity_chaos, palette, absurdity, instability }` as `u8` 0–100.
- `ShareCode`: encode/decode seed (u64) + 7 sliders (7 bits each) + generator version (u8) + 8-bit checksum → 26 Crockford base32 symbols (130 bits including 1 pad bit), printed with an `LS` prefix and dashes (34 characters). Input ignores case, dashes and spaces. Round-trip and corruption tests.
- `Generator::sample(p) -> f32` SDF: Enclosure blends open sky (sparse floating islands) → caverns → dense mine shafts; Density adds pillars and floating rocks. Level bounds are a finite box (default 256 × 128 × 256 u), sealed at the edges.
- `ChunkStore`: 32³ cells per chunk, lazily generated, edit log applied on top; `apply(TerrainEdit)` returns dirty chunk coordinates.
- Meshers: `surface_nets(chunk) -> Mesh` (positions, normals, indices, per-vertex paint team) and `dual_contouring(chunk)`; both seam-free across chunk borders.
- Paint layer: per-surface-cell team id; coverage stats per team.
- Queries for physics: `sdf(p)`, `normal(p)`, `raycast(origin, dir, max) -> Option<Hit>`, `sphere_overlap`.
- **Done when:** golden hashes match native vs WASM; meshing a 32³ chunk takes < 2 ms native release (benchmark printed by a test or bench); remeshing after one 3 u crater touches ≤ 8 chunks.

### 4.3 ls-sim
- `ShipState` (pos, vel, orientation, angular vel, hull, energy, boost, scrap, weapon states) and `InputCmd` (tick, thrust axes −1..1, look deltas, roll, boost, fire primary/secondary, weapon select, scavenge).
- Flight model: thrust capped per axis in ship space (cruise 12 u/s, boost 16.5 u/s per axis → 28.5 u/s 3-axis diagonal), damping, horizon assist option.
- Resources: energy regenerates only while not boosting; boost refills from hard braking and near-miss wall scrapes; hull only from scavenging scrap (hold R near debris/scrap pickups); overdrive burns 2 hull per 1 energy when energy is empty.
- Weapons loaded from `data/weapons/*.ron`: speed, lifetime, damage, fire interval, cost (energy / scrap / count), splash, knockback, terrain effect (crater radius, paint radius), shield interaction field (unused in M1 but present).
- Projectiles never inherit shooter velocity; swept collision against terrain and ships.
- `RuleSet` loaded from `data/rulesets/*.ron`: per-weapon availability (LoadoutAndPickup / PickupOnly / LoadoutOnly / Banned), starting loadout, pickup spawn weights and respawn times, friendly fire percent, allowed ship types, absurdity.
- `World::step(inputs) -> Events` is deterministic given the same inputs.
- Paint the Void: two teams, match timer (default 5 min), score = team share of painted surface cells, respawns.
- **Done when:** unit tests cover the speed model numbers from the design doc, resource rules, each M1 weapon, rule-set enforcement (banned weapon cannot be fired or picked up), and a replay test (same inputs → same state hash).

### 4.4 ls-net
- Messages: `Hello/Welcome` (share code, rule set, player id, team, edit log), `Input` (redundant last 3 commands), `Snapshot` (tick, acked input, ships, projectiles, new edits, scores), `Event` (hits, kills), `Ping/Pong`.
- Quantized ship state ≤ 18 B: position 3 × 16 bit within level bounds, smallest-three quaternion in 32 bits, velocity 3 × 16 bit, flags 16 bit.
- Snapshot delta against the last acked snapshot.
- `Transport` trait with send-unreliable, send-reliable, recv; implementations live in `ls-server` and the web client.
- **Done when:** round-trip property tests, a size test proving the 18 B budget, and a bandwidth estimate test: 32 ships x 18 B x 30 Hz of ship data ≤ 17 KiB/s, whole snapshot including header ≤ 18 KiB/s, before delta compression.

### 4.5 ls-server
- CLI: `ls-server --bind 0.0.0.0:7777 --code <share code> --ruleset data/rulesets/paint_the_void.ron --max-players 8`.
- Fixed 60 Hz sim thread, 30 Hz snapshots, per-client input buffers, lag compensation by rewinding ship positions up to 250 ms for hit tests.
- WebSocket endpoint first; WebTransport endpoint second (self-signed cert generated at startup, hash printed and served at `GET /cert-hash`).
- Serves the built web client statically in dev mode for one-command local play.
- **Done when:** 8 bots play a full Paint the Void match without desync warnings; server tick stays under 4 ms p99 on a dev machine.

### 4.6 ls-wasm and web client
- `ls-wasm` exposes: decode share code, generate + mesh chunks (returns typed arrays), apply edits, client-side prediction step for the local ship.
- Web client: WebGPU init, chunk mesh upload and culling, simple lit shading with team paint colors, projectiles and ship meshes, 6DOF camera with pointer lock, controls from the design doc, HUD, share-code entry screen, connect to server, prediction + reconciliation, 100 ms interpolation for remote ships.
- **Done when:** a player can open `http://localhost:7777`, enter a share code or accept the server's, fly, shoot, crater terrain, paint, and see team scores update with 7 bots.

### 4.7 ls-bots
- Headless clients reusing `ls-net` and `ls-sim` prediction; simple behaviors (wander through open space, aim at nearest enemy, paint walls).
- CLI: `ls-bots --server ws://127.0.0.1:7777/ws --count 7`.

## 5. Work breakdown and orchestration

Work runs as orchestrated waves of parallel work packages. Packages in the same wave own disjoint directories, so they can work in one tree without conflicts; each uses its own `CARGO_TARGET_DIR` to avoid build-lock stalls. The orchestrator commits after each wave once builds and tests pass.

| Wave | Work package | Owner directories | Depends on |
| --- | --- | --- | --- |
| 1 | Scaffold: workspace, crate skeletons, `ls-math` complete, `data/` schemas, `web/` Vite skeleton, `tools/ci` script, `.gitignore` | root, `crates/ls-math`, `web/`, `tools/`, `data/` | — |
| 2a | World generation, share codes, meshers, edits, paint, golden hashes | `crates/ls-worldgen` | 1 |
| 2b | Simulation, weapons, rule sets, Paint the Void | `crates/ls-sim`, `data/` | 1 (terrain via a `TerrainQuery` trait) |
| 2c | Protocol, quantization, deltas | `crates/ls-net` | 1 |
| 2d | WebGPU renderer, camera, input, HUD shell (against a test mesh) | `web/` | 1 |
| 2e | Review and verify wave 2 (build, tests, clippy, determinism rules) | read-only, then fixes | 2a–2d |
| 3a | Server: tick loop, rooms, WebSocket transport, lag compensation | `crates/ls-server` | 2 |
| 3b | WASM bindings + client integration: terrain from WASM, prediction, interpolation, connect | `crates/ls-wasm`, `web/` | 2 |
| 3c | Bots | `crates/ls-bots` | 2 |
| 3d | End-to-end test: server + 7 bots + determinism cross-check (Node runs WASM golden hashes) | `tools/` | 3a–3c |
| 4 | WebTransport transport, dual contouring upgrade, performance pass | server, worldgen, web | 3 |
| 5 | Documentation: architecture and dev guide in `docs/`; player manual and hosting guide in `userDocs/` | `docs/`, `userDocs/` | 3 |

### 5.1 Milestone 1 status

Updated in wave 5 (docs). Verified with release builds in this tree: the wasm32
unit tests, the native worldgen golden/timing, sim replay and match setup tests, `tools/determinism-check.mjs` (6/6 share codes match), `cargo test -p
ls-bots --release`, the `ls-server` WebSocket and WebTransport tests, and `tools/e2e.mjs`
(4 bots for 30 s: all 22 checks pass; 8 bots over WebTransport for a full match and restart on an
idle machine: all 23 checks pass, worst window p99 241 us).

| Wave | Status |
| --- | --- |
| 1 Scaffold | Done (commit `936b75c`) |
| 2a-2e Worldgen, sim, net, renderer, review | Done (commit `936b75c`) |
| 3a-3d Server, WASM client, bots, e2e | Done (commit `f26e093`) |
| 4 WebTransport | Done: server endpoint (`crates/ls-server/src/wt.rs`, UDP, self-signed cert, `/cert-hash`), browser transport with WebSocket fallback, bots `--transport wt`, e2e `--transport wt` |
| 4 Dual contouring | Mesher implemented, seam-free and golden-hashed, but gameplay still meshes with surface nets: dual contouring costs 4-13 ms per busy chunk against 0.5-0.8 ms, too slow for the per-frame remesh budget |
| 4 Performance pass | Done: `ls_worldgen::RegionSampler` (faster chunk generation, same bits, golden hashes unchanged) and the `worldgen_bench` example. Server tick: p50 about 0.1 ms, p99 typically 0.2-0.5 ms with 8 bots |
| 5 Documentation | `docs/`: index, architecture overview, netcode, determinism, dev guide. `userDocs/`: player manual and hosting guide. Reviewed against the code and `--help` output |

Acceptance criteria (section 4):

| Module | Criteria | State |
| --- | --- | --- |
| 4.1 ls-math | Tests on native and wasm32 | Met |
| 4.2 ls-worldgen | Golden hashes native = WASM; < 2 ms surface nets per chunk; crater touches ≤ 8 chunks | Met (0.5-0.8 ms per busy chunk; `crater_dirties_at_most_eight_chunks`) |
| 4.3 ls-sim | Speed model, resources, each weapon, rule-set enforcement, replay hash | Met |
| 4.4 ls-net | Round trips, 18 B ship state, bandwidth estimate | Met (`bandwidth_32_ships_at_30_hz`) |
| 4.5 ls-server | 8 bots play a full match without desync warnings; p99 < 4 ms | Met: `tools/e2e.ps1 --transport wt --count 8 --duration 330` on an idle machine: full match and restart, 0 desyncs, 0 protocol errors, 0 skipped ticks, worst window p99 241 us (max 297 us). An earlier run while the machine was compiling showed isolated spikes up to 7.5 ms p99 |
| 4.6 ls-wasm + web | Player opens `http://localhost:7777`, flies, shoots, craters, paints, sees scores with 7 bots | Implemented; the client core is tested headless against a live server and the WebTransport connection was checked in headless Chrome, but no person has played it in a browser yet |
| 4.7 ls-bots | CLI and behaviours | Met |

Gaps left at the end of M1 (kept as written then; M2 closed several, see the notes in
brackets):

- **Browser acceptance is manual.** No automated browser run covers 4.6 (WebGPU rendering,
  pointer lock, WebTransport in a real browser); a headless-browser smoke test would close it.
  [M2: closed by the browser smoke test, `tools/browser-smoke`, part of `tools/ci.*`.]
- **Dual contouring is not used in play** (see wave 4 above): either make it fast enough for
  the remesh budget or keep surface nets for M1 and move sharp edges to a later milestone.
  [Scheduled: M4, see §8.]
- **Soak test.** Passed manually: 3 bots for 60 minutes (12 matches, 0 protocol errors, 0 desyncs, 0 disconnects, max reconciliation error 0.134 u, server p99 about 0.06 ms). It is not part of `tools/ci.*`.
- **No hosted CI.** `tools/ci.ps1` / `tools/ci.sh` run locally only. [Decided: no hosted CI; the pre-push hook runs the full check on pushes to the public remote, see §8.]
- **Handshake does not check game data.** Weapons and ship tuning are compiled into every
  binary and are not compared in `Hello`/`Welcome`; a client built from different `data/` would
  desync silently. A data hash in the handshake (or bumping `PROTOCOL_VERSION` on data
  changes) would catch it. [M2: closed; `Hello` carries `ls_sim::data_hash`, mismatches are
  rejected with `DataMismatch`.]
- **Lag compensation estimates the shooter's view tick** from the acked snapshot (error below
  one tick on average); an exact value needs the client's render tick in `InputMsg`, a protocol
  change (see [architecture/game-glue.md](architecture/game-glue.md#lag-compensation)).
  [Scheduled: M5, see §8.]
- **Pickups, scrap piles and wrecks are not drawn** in the browser (they work in the simulation;
  see `userDocs/player-manual.md`). Remote pilots show as "Player N", not by name. [M2: closed;
  generic entities are drawn from their data-driven visuals and name tags show player names.]

## 6. Testing strategy

Commands and details: [dev-guide.md](dev-guide.md#4-tests) and [architecture/determinism.md](architecture/determinism.md).

- `cargo test --workspace` for all Rust crates, `cargo test -p ls-bots --release` for the bot end-to-end tests; `cargo clippy --workspace --all-targets -- -D warnings`; `cargo fmt --all -- --check`.
- Unit tests of `ls-math`, `ls-net`, `ls-sim`, `ls-worldgen` and `ls-game` on wasm32 under Node (`wasm-bindgen-test-runner`), including the worldgen golden hashes and the sim replay hash.
- `cargo build -p ls-wasm --target wasm32-unknown-unknown --release` + `wasm-bindgen` + `tools/determinism-check.mjs` comparing the package's golden hashes with the native fixture.
- `npm run typecheck`, `npm test` and `npm run build` in `web/`.
- Replay tests: recorded input streams must produce identical state hashes.
- End-to-end: `tools/e2e.ps1` / `tools/e2e.sh` (server + 7 bots for 90 s with log checks; a full match with `--count 8 --duration 330`). Soak test: server + 7 bots for 10 minutes (`ls-bots --duration 600`), checking tick time and desync counters. Both are manual, not part of CI.
- Since M2: the browser smoke test (`tools/browser-smoke.*`, headless Chrome or Edge with WebGPU against real servers) and the staleness check of the generated player reference (`node tools/gen-weapon-docs.mjs --check`).
- `tools/ci.ps1` and `tools/ci.sh` run everything above except the end-to-end and soak runs, in order.

## 7. Risks

| Risk | Mitigation |
| --- | --- |
| Float drift between wasm32 and x86_64 | Determinism rules, `libm`, golden hashes in CI from day one |
| Remesh cost after big explosions | Surface nets first, per-frame remesh budget, dirty-chunk queue, benchmarks |
| WebTransport setup friction (certs, browser flags) | WebSocket first behind the `Transport` trait; cert hash endpoint |
| 6DOF prediction errors in tight tunnels | Same `ls-sim` code on client (WASM) and server; reconciliation with smoothing |
| Scope creep from the full design | Strict M1 table above; everything else goes to later milestones |

## 8. Milestones

| Milestone | Status | Content |
| --- | --- | --- |
| M1 Vertical slice | Done | See sections 1–5 |
| M2 Arsenal and physics | Done | All weapons from the design doc, Tectonic Charge, debris physics, surface states, ship types, gadgets (Shield, Cloak, Decoy), rule set editor ([arsenal-framework.md](architecture/arsenal-framework.md)) |
| M3 Modes and lobby | Done with exceptions (soak tick p99 on a quiet machine, private rooms' tick budget under load, the Tectonic collapse tick; all later closed or listed under [open items](#open-items)) | Team Brawl, The Squeeze, Instagib, Heist, Hot Reactor, Last Color Standing, duels; lobby in `ls-server` with match rotation, optional directory service for the server list, invites, party codes ([modes-and-lobby.md](architecture/modes-and-lobby.md)) |
| M4 The level has moods | Done with exceptions (visual sign-off of the gallery and Belt Up looks and the listening review passed on 2026-12-19; thin-rock steps accepted as an exception; the cave-in remesh budget partly met; soak: bot-process stalls caused 6 server input-starvation warnings, tick p99 met outside load bursts; see [open items](#open-items)) | Comedy director with moods and all 18 events, remaining sliders (verticality, gravity chaos, palette, instability), monochrome levels and pigment, The Architect, the asteroid belt and the racing mode Belt Up, the Paperweight, world workshop, audio foundation ([moods-and-world.md](architecture/moods-and-world.md)); carried over: Tectonic collapse tick, dual contouring in play; M3 leftovers: thin-rock jaggies, bore-rim folds, reference mid-GPU timings, teams 3/4 spawn zones, quiet-machine soak (status below) |
| M5 Platforms and ops | Next: plan decided, starts after the code-quality audit's fix wave — [milestone-5-plan.md](milestone-5-plan.md) (decisions in §8) | Tauri app for Windows with UDP (QUIC datagrams), regional deployment artifacts with Nomad and a local multi-region simulation (no real cloud deployment in M5), bandwidth optimization; dropped: the WebRTC and WebGL2 fallbacks (WebGPU only); carried over: every M5 item below, the M3 security gaps, the M4 exceptions, the own-death kill-cam and the grumpy mood's cave-ins |
| M6 Coop and business | Planned | Deep Dig, Tethered, Escort the Intern; cosmetics store, creator economy |

### Carried-over items

Open items from finished milestones, scheduled into the milestone where they fit. Each
milestone plan copies its items into its own scope table when it starts.

**M3 Modes and lobby** (all five taken into M3; four closed, one partly closed and its rest
moved to M4)
- **Match rebuild blocks joins.** *From M1.* **Closed in M3 A3:** the next room (warm-up or
  match) is built on an `ls-build` worker thread while the current room keeps running, and
  swapped in with a new `Welcome` on the open connection; a join during a build joins the
  running room at once. Evidence: `ls-server` `sim::tests::joins_during_the_next_match_build_are_welcomed_at_once`
  and `tests/rooms.rs` `matches_rotate_on_one_connection_and_joins_never_wait_for_a_build`
  (the join is served by the running room, checked by its `Welcome` epoch, with a 2 s build
  delay; wall clock under half of it; 14 ms in a wave D re-run); C3's e2e rotation (`--playlist quick`, 9 matches, 144
  in-place transitions, 0 disconnects). The 200 ms wall-clock figure was measured in the wave D
  soak: 24 Welcome probes during next-room builds over 60 minutes, worst 14.5 ms.
- **Tectonic collapse tick spike.** *From M2.* **Partly closed in M3 A1:** the crack craters
  are spread over the next 6 ticks (at most 16 per tick, the same set as before:
  `tectonic_charge::tests::cracks_spread_over_six_ticks_and_match_the_m2_set`), so the crack
  ticks stay under 2 ms (`cargo test -p ls-game --release --test tectonic_tick`; wave D re-run:
  0.5-0.9 ms per crack tick). The collapse tick itself still costs about 3.5-5.3 ms (5.3 ms in
  that re-run): the single exact 35 u crater's bake in
  `ls_worldgen::ChunkStore::apply_geometry` / `bake_edit` (a `room_open` generator call per
  corner of its reach box). The rest moves to M4 (below).
- **Weapon state on the wire.** *From M2.* **Closed in M3 A2** (protocol 5): `NetWeapon`
  carries `WeaponState::shots` and a weapon-state byte. Evidence: `ls-game`
  `server::tests::inventory_carries_shots_and_weapon_state`, `ls-wasm`
  `shots::tests::fan_phase_follows_the_inventory_shot_count` (no fan-phase inference left) and
  `game::tests::paint_colour_comes_from_the_inventory_after_a_rejoin`.
- **Own Leech Arc beam drawn locally.** *From M2.* **Closed in VQP** (`crates/ls-wasm/src/beam.rs`,
  `Game.localBeam()`). Evidence: `ls-wasm` `game::tests::own_leech_arc_beam_is_drawn_locally_at_once`
  (the beam shows on the firing frame, without the server's cue).
- **Bot navigation cost.** *From M2.* **Closed in M3 A5** (`ls-bots` `nav_cache.rs`: one grid
  build per world per process, on a worker thread). Evidence: `nav_cache` unit test
  `second_acquire_reuses_the_build`, `tests/nav_cache.rs` (release, 8 bots on one world: 3.7-5.7 s
  of navigation time per bot before, 0.44-0.63 s after, 8.4-9.1x).

**M4 The level has moods** (both items taken into M4; both closed, see below; the M3 leftovers
M4 also took over are listed after them)
- **Tectonic collapse tick (rest of the M2 item).** The collapse tick's single 35 u crater still
  costs about 3.5-5 ms in release (target: under 2 ms; p99 is unaffected). Make the big crater's
  bake cheaper in `ls-worldgen` (skip `room_open` for corners the edit leaves unchanged, or bake
  big craters lazily per chunk); `crates/ls-game/tests/tectonic_tick.rs` holds the collapse tick
  to 8 ms until then. A worldgen job, so it goes with the M4 worldgen work. *From M2, via M3.*
  **Closed in M4 A2:** `ChunkStore::bake_edit` evaluates only the corner rows within the
  crater's reach with a vectorized, bit-exact row kernel (35 u crater over 48 chunks: bake
  0.6-1.0 ms, was 2.2-2.5 ms; whole `apply` 1.1-1.6 ms, was 4.0 ms;
  `bake_matches_the_reference_bake` checks every corner bit for bit), and
  `tectonic_tick.rs` now asserts the collapse tick under 2 ms (best of three). Evidence: 1.36 ms
  on a quiet machine (A2), 1.96-2.01 ms on a busy one (C6), 1.89 ms in a wave D re-run
  (other packages building: `cargo test -p ls-game --release --test tectonic_tick`,
  the six crack ticks after it 0.32-0.45 ms). The assertion is load-sensitive: on a saturated
  machine it can exceed 2 ms (C7 saw 2.3 ms), which is the hosted-CI item under M5.
- **Dual contouring in play.** The sharp-edged mesher is golden-hashed and seam-free but costs
  4–13 ms per busy chunk against 0.5–0.8 ms for surface nets, so gameplay still meshes with
  surface nets. Make it fit the per-frame remesh budget (or remesh with it in the background)
  to get the crisp mine look from the design doc. *From M1.* **Closed in M4 A2**: the surface-nets mesher places the vertex of
  sharp-feature cells by dual contouring's QEF (`feature_vertex`), so mine shafts get true
  edges and corners while AO, material weights, thin passes and seams stay; mine-shaft corner
  error at feature cells p95 0.400 -> 0.025 u (0.041 u on generator version 4;
  `mesh_quality`'s `mine_shaft_corners_are_sharp` bounds it at 0.045 u). The mesh time rose
  25-47 % against the planned +20 %; **Decision: that cost is accepted**, with The Squeeze remesh benchmark's p99 limit at the 4 ms client
  frame budget (`crates/ls-game/tests/squeeze.rs` passes in a re-run). The standalone
  `dual_contouring` mesher stays as a golden-hashed reference.

M3 leftovers taken into M4:
- **Teams 3 and 4 spawn zones.** **Closed in M4 A1:** generator version 4 adds a cavern at each
  z end; `ls_game::setup` spawns teams 2 and 3 there with 3 and 4 teams (the setup sweep and a
  4-team spawn test).
- **Bore-rim folds.** **Closed in M4 A2:** lid quads across a bore mouth are left out, 9 of 560
  -> 4 of 552 folded triangles at the gallery bore mouth; `tests/thin_tunnels.rs` now allows
  1 in 100 (was 1 in 50).
- **Thin-rock jaggies.** **Partly closed in M4 A2:** blades of 0.4 and 0.6 u are drawn whole
  (no holes, faces within 0.001 u; `thin_rock_blades_are_drawn_whole`), but the `cave-sunbeam`
  left-edge jaggies sit on 0.85-0.9 u shells and are unchanged. **Decision (2026-12-19):** accepted
  for now; revisited after the remesh performance work, if it frees mesh time.
- **Quiet-machine soak.** **Closed:** the M3 soak re-run on a quiet machine met tick p99 < 4 ms per room and the 12:04 stall did not
  recur; its cause stays unattributed (no per-tick log of slow steps exists yet). The M4 soak
  (wave D's D4) met tick p99 < 4 ms per room outside load bursts again; its open
  items (bot-process stalls) are scheduled in M5 ([open items](#open-items)).
- **Reference mid-GPU timings.** **Open, rescheduled:** no GTX 1660 / RX 6600 / M1 class machine
  was available; every M4 package recorded its GPU cost on a high-end desktop GPU with an estimate for the
  reference class (decision §8 question 11: measure the development machine's integrated
  GPU as a floor in M4 D5, keep the criterion "estimated"). The measured run moves to M5 unless hardware turns up
  during D5.

Open at the end of M4's wave C, not built in M4 (first item of M4's cut order):
- **Kill-cam after your own death**: the kill-cam window exists for the
  Tired announcer event only (`web/src/game/killcam.ts`); the setting "after your own death in
  modes with respawns" was the first item of the cut order. Moves to M5 (client work, no
  protocol change); the cut was confirmed on 2026-12-19.

**M5 Platforms and ops** (all taken into [milestone-5-plan.md](milestone-5-plan.md) §1, decided)
- **Bandwidth worst case (accepted for now).** Busy 32-ship fights average within
  17,280 B/s at every baseline age, but the busiest snapshots are up to about 6 % over at a
  4-tick and 19 % over at a 6-tick baseline (`busy_fight_with_projectiles_fits_the_budget`).
  New projectiles' velocity residuals dominate: predict them from the owner's orientation and
  weapon speed, or send coarser new-projectile velocities (protocol change). *From M2.*
- **Exact lag-compensation view tick.** The server estimates what the shooter saw from the
  acked snapshot (under one tick of error on average); sending the client's render tick in
  `InputMsg` makes it exact (protocol change). *From M1.*
- **Hosted CI.** **Declined:** verification stays local (`tools/ci.*`, run by the pre-push hook
  on pushes to the public remote; [dev-guide](dev-guide.md#5-ci)). Releases are built, signed
  and published locally. *From M1/M2.*
- **Tick timing is wall-clock.** e2e p99 checks fail under outside load (parallel builds,
  other background processes); stress and soak runs need a quiet machine or a CPU-time based check. *From M2.*
- **Chrome/Edge console warning** "powerPreference option is currently ignored" on Windows
  (crbug 369219127); drop the option on Windows once the renderer targets more platforms.
  *From M2.*
- **Reference mid-GPU gallery timings.** One gallery run on a GTX 1660 / RX 6600 / Apple M1
  class machine (`gallery.mjs --label refgpu-<name>`) to replace the estimates of the VQ
  packages and M4 (ink, wells, events, belt, the Architect's map view). Decision (M5 question
  10): no rented GPU; the maintainer measures on real hardware separately, outside the M5
  packages. *From M3, via M4.*
- **Kill-cam after your own death** (setting, default on in respawn modes, skipped by any key).
  *From M4; confirmed for M5 wave A (M5 question 11).*

### Open items

Everything still open from the finished milestones (M2, M3, M4 and the visual quality track),
in one list. The decisions and rules of those milestones live in the standing docs
([moods-and-world.md](architecture/moods-and-world.md),
[modes-and-lobby.md](architecture/modes-and-lobby.md),
[arsenal-framework.md](architecture/arsenal-framework.md),
[renderer.md](architecture/renderer.md), [audio.md](architecture/audio.md), the
[design doc](design/game-design-doc.md)). Items marked *M5* are scheduled in
[milestone-5-plan.md](milestone-5-plan.md) §1; the others wait for a milestone or a decision.

**Reviews and sign-offs**
- Done on 2026-12-19: the visual sign-off of all 173 M4 gallery scenes (event strips, palette
  steps, wells, moods, the workshop, the Architect's views, Belt Up's belt, radiation and EXIT
  looks, the start screen, lobby and ship bay; exposure, bloom, the AgX look and grades; the
  team-tinted cockpit hull frame), which closes M4's visual and Belt Up criteria, and the
  listening review of every synthesized sound, which closes the audio criterion.
- **Belt Up into `DEFAULT_ROTATION`** (`crates/ls-server/src/playlist.rs`): the time trials are
  met; it waits only for the visual sign-off.
- **Headlight cone**: the sealed default world (Enclosure 50) is lit mostly by the headlight
  flood. **Decision (2026-12-19):** try a tighter `HEADLIGHT_SPOT` cone; the maintainer picks
  from a before/after gallery pair.

**Performance and measurements**
- **Reference mid-GPU timings** (GTX 1660 / RX 6600 / Apple M1 class, `gallery.mjs --label
  refgpu-<name>`): nothing measured, every figure in renderer.md is an estimate (the VQ passes,
  M3's mode pass, M4's ink 0.6-0.9 ms against 0.8, wells 0.3-0.5 against 0.4, event visuals
  1.0-1.7 against 1.0, the belt pass 0.8-1.8 against 0.8, the Architect's map-view terrain).
  The maintainer measures on real hardware outside M5; *M5* re-measures the integrated-GPU
  floor.
- **Track acceptance not yet shown**: 60 fps at 1080p "high" on the reference GPU in the fight
  scene (worst frame at most 20 ms over 60 s); "medium" at 60 fps on an Iris Xe class GPU (1080p
  or 900p with dynamic resolution), with a whole-gallery run on that class
  (`--power low --quality medium --budget-scale 1.75`); zero validation errors on both Chrome
  and Edge.
- **Sunlit cave frames take about 60 ms on the integrated GPU** (dev-guide "Integrated-GPU
  floor"): needs terrain LOD or cheaper far shading.
- **Meshing cost**: VQ3a meshing is about 2x per chunk (accepted; every chunk fits the 4 ms
  budget) and A2's mesher 25-47 % slower again (accepted). `ls_math::det::sqrt` still calls
  `libm::sqrtf`, about 10 % of meshing and generation time on wasm32; `f32::sqrt` gives the same
  bits.
- **Remesh benchmarks per edit source** (*M5*): cave-ins and Architect strokes have no
  benchmark of their own (strokes measured once at a client remesh p99 of 4.1-5.3 ms per
  touched chunk); The Squeeze shell and Cat paw have one.
- **Load-sensitive timing tests**: `crates/ls-game/tests/tectonic_tick.rs` (1.96-2.6 ms on a
  busy machine against its 2 ms assert) and The Squeeze remesh benchmark are wall-clock (*M5*:
  CPU-time ticks).

**Soak findings**
- **Bot process stalls** (*M5*): all bots stall 57-250 ms per think turn at once on a quiet
  machine, mostly in Architect matches (5 of the 6 starvation warnings of the M4 soak); bots send
  inputs for a new room only after its first snapshot.
- **Server-side slow steps**: no per-tick log of terrain edits and events for slow steps (the
  M3 soak's 77-97 ms duel stall on a quiet sample stays unexplained); why the nearly idle duel
  room thread is the first to be descheduled under load; bots' inputs arrive late by design of
  their clock (100-200 late inputs per 5 s window with 8 bots, little margin before the
  starvation limit); the server's window counters restart at a room swap.
- **Not covered by any soak yet**: bots over WebTransport, the directory under soak, browser
  clients.

**Gameplay and behaviour**
- **Own-death kill-cam** (*M5*, wave A): only the Tired announcer event uses the kill-cam.
- **The grumpy mood's extra cave-ins** (*M5*): Instability ignores the mood today.
- **Cat paw model**: the outer claws sit about 5.5 u out, the grooves are `claw_gap` 7 u apart;
  align the model or the data.
- **Belt Up and Architect gaps** (outside M5 unless a package owns the file): a heat reset's
  event end reaches clients only with the next snapshot; joining during start lights resets the
  heat (also ending an event forced by `--event-schedule`); the lag-compensation overlap refusal
  runs in every mode; with more than 8 Belt Up players a waiting player without a seat never
  races (the 8-player cap prevents it today); the Architect's per-player points travel in
  `meter`, not a results field; mid-round architect promotion only works in round 1's first
  10 s.
- **Bots**: the bot architect is weak (rounds of 25-30 s, runners usually escape); bumps
  between racing bots are rare; the flight from a cave-in warning is only unit-tested.
- **The Squeeze in the client**: the predictor uses the shell of the newest predicted tick also
  when it replays older inputs (a misprediction of up to one step at a moving wall); normals and
  occlusion of chunks next to a moving wall can lag until they are remeshed (positions are
  exact).
- **Simulation limits**: carved holes stop a ship that geometrically fits about 0.4 u early at
  the rim (the edit field is only a bound there); the wreck's hull type is guessed on the client
  (`WreckTypes`; replicating the ship type in the wreck's state bytes would make it exact).
- **Ideas not scheduled**: a next-match vote between three options; other modes on belt worlds
  (Team Brawl in radiation was named a candidate); bumps in other modes and the Paperweight in
  other rule sets after play-testing; ranked playlists with a live balance list.

**Server and web gaps** (*M5*)
- M3 security gaps (duel answers and party tags without a token, directory address squatting
  and fake presence, no backoff for failing next-room builds, a panicked private room keeps its
  slot, a join racing a closing private room gets no `Reject`); private rooms and duels ignore
  `--ban` and `--balance-list`; the plain-HTTP directory URL on `https://` pages; no
  forwarded-for handling in the directory.
- Web: the party panel's polls never stop after a disconnect; the 7-column server table at
  phone width; the weapon panel overlaps the hull panel at 360 px; the lobby card is not
  focused; the race portal hum and the Architect's ink particles keep going on the results
  screen; the mood badge overlaps the mode bar on phones; iOS audio resumes only after the page
  is hidden and shown; `ArchitectHud` rebuilds its plate on every change.

**Visual and mesh polish**
- **Thin rock** (*M5*; accepted for now on 2026-12-19): a 1.2-2 u blade in `cave-sunbeam` still shows steps (raising
  `THIN_ROCK_ACROSS` to 1.25 made it worse); bore mouths keep a few folded triangles where the
  rim crosses a cell; carved holes narrower than about 0.55 u radius (Plasma Repeater pits) are
  only what the grid samples.
- **Rendering**: VQ9 sun shafts only appear at Enclosure 37-49; ship shadows reach only 40 u
  from the camera; the own cockpit frame is neither refracted while cloaked nor exempt from Last
  Color Standing's monochrome (the meter tint shows on other ships only); explosions are
  paper-white in ink levels; runner hulls are dark at 20 u in unlit tunnels in the architect's
  free view; kill-cams draw no event props or particles; retro title cards use Courier (no pixel
  font).
- **Effects deviations** (accepted, listed for a revisit): a death throws hull-shard sprites,
  not the wreck parts; explosion size follows shape and visual scale, not the splash radius;
  damage smoke does not see repairs.
- **Start screen**: the lobby flythrough only runs while the mouse is free;
  `prefers-reduced-motion` stills the logo but not the flight; the backdrop shows about 6 s
  after load.
- **Audio**: the announcer pack comes from the share-code hash until the match seed reaches the
  client; no audio occlusion.

**Tooling**
- `?event=` does not work in the synthetic gallery scenes; the smoke's `moods` phase rarely
  frames the props, and the `race` phase checks wire and mode state rather than the race HUD's
  DOM; `tools/browser-smoke/models.mjs` reported `in-flight: never ready` (unverified since).
- The module docs of `crates/ls-sim/src/events/mod.rs` still describe the first stub events.
