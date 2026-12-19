# Shared contracts

These types live in `crates/ls-math` so that crates developed in parallel (`ls-worldgen`,
`ls-sim`, `ls-net`, `ls-wasm`) agree on them without depending on each other. Changing any
of them is a cross-crate change: update this page, and every implementer and caller, in
the same change.

Overview of all crates: [overview.md](overview.md); determinism rules and golden hashes in
depth: [determinism.md](determinism.md).

## Coordinates, units and time

| Item | Convention |
| --- | --- |
| Handedness | Right-handed, `+Y` up |
| Ship / camera axes | Forward `-Z`, right `+X`, up `+Y` (`Quat::forward/right/up`) |
| Quaternion order | `a * b` = rotate by `b`, then by `a`; `Quat::rotate(v)` or `q * v` |
| Length | 1 u = one ship length (`f32`) |
| Time | `Tick(u64)` at `TICK_HZ = 60`; `DT = 1.0 / 60.0` (`f32`, bits `0x3c888889`) |
| Durations from data | seconds in RON, converted with `Tick::ticks_for_secs` |
| Level box | `ls_worldgen::Generator::bounds()`, min corner at the origin (not centred); sealed by 2 u walls, outside counts as solid. Generator version 4: one of five boxes by Verticality (`[0,256] x [0,128] x [0,256]` u at 40-59) or the belt box `[0,320] x [0,96] x [0,320]` u (see "Levels" below); readers take the real bounds |
| Connection network | Since generator version 2: every classic level carves 8 caverns (4 x 2 grid; the outer columns in the team spawn zones) and 9 + 3 tunnels of radius 4 u linking them, applied last as `max(terrain, carve)` (`ls_worldgen::network`); version 4 adds a team 2/3 cavern at each z end (2 tunnels each) and, from Verticality 60, an upper layer of 8 hubs with 11 more tunnels. Tunnel centre lines keep at least 3 u of clearance. `ls_game::setup` only places spawns and pickups with a straight 1.5 u (`CONNECT_MARGIN`) link to it. Belt levels have no network |

## Determinism

The rules (floats, `ls_math::det`, no `mul_add`, ordering, no environment) and the golden-hash
tests are in [determinism.md](determinism.md). The contract part is the RNG streams:

- `SplitMix64` derives seeds; `Pcg32::new(seed, stream)` (reference PCG32) or
  `Pcg32::from_seed(seed, stream)` (seed scrambled first) gives each subsystem its own stream,
  so adding a draw in one place never shifts another.
- Stream ids in use:

  | Constant | Value | Use |
  | --- | --- | --- |
  | `ls_sim::world::RNG_STREAM_PICKUPS` | `0x5349_4d5f_5049_434b` ("SIM_PICK") | Weapon pickup rolls, seeded with `Pcg32::from_seed(match_seed, ..)` |
  | `ls_game::setup::RNG_STREAM_SPAWNS` | `0x4741_4d45_5f53_504e` ("GAME_SPN") | Team spawn point placement, `Pcg32::from_seed(world_seed, ..)` |
  | `ls_game::setup::RNG_STREAM_PICKUP_POINTS` | `0x4741_4d45_5f50_4b50` ("GAME_PKP") | Pickup point placement, `Pcg32::from_seed(world_seed, ..)` |
  | `ls_sim::modes::the_squeeze::RNG_STREAM_SQUEEZE` | `0x5349_4d5f_5351_5a45` ("SIM_SQZE") | The Squeeze: safe-zone centres, `Pcg32::new(mix64(match_seed ^ mix64(phase ^ stream)), ..)` per phase, and wall scrap, `Pcg32::new(mix64(match_seed ^ mix64(tick ^ stream.rotate_left(17))), ..)` per batch |
  | `ls_sim::director::RNG_STREAM_MOOD` | `0x5349_4d5f_4d4f_4f44` ("SIM_MOOD") | The comedy director and its events (`director::mood_rng(match_seed, tick, key)`): `Pcg32::new(mix64(match_seed ^ mix64(tick ^ key.rotate_left(17) ^ stream)), stream)`, a fresh generator per draw; key 0 the roll, 1 the mood drift, 2 the event choice, `(event index << 32) ^ k` the events (`EventCtx::rng`) |
  | `ls_sim::behavior::RNG_STREAM_MODULES` | `0x5349_4d5f_4d4f_4453` ("SIM_MODS") | Weapon and gadget modules (`Ctx::rng(key)`): `Pcg32::new(mix64(match_seed ^ mix64(key ^ tick.rotate_left(32))), ..)`, a private stream per key and tick. Seed Grenade growth uses the same stream id keyed only by the match seed and the projectile id (no tick: `seed_grenade::growth`). M4 world physics draw the same way with fixed keys: cave-in shapes `instability::CAVE_IN_RNG_KEY` (`0x4341_5645_494e`, "CAVEIN"), pigment respawn points `pigment::PIGMENT_RNG_KEY` (`0x0050_4947_4d45_4e54`, "PIGMENT"); The Architect's strokes (M4 B4): the Absurdity+ event choice `the_architect::STROKE_EVENT_RNG_KEY` (`0x4152_4348_4556`, "ARCHEV") at the acceptance tick, the Instability+ cave-in `STROKE_CAVE_IN_RNG_KEY ^ stroke id` (`0x4152_4348_4356`, "ARCHCV") at the telegraph's end |

  The simulation's `match_seed` (`WorldConfig::seed`) is
  `mix64(world_seed ^ ls_game::setup::MATCH_SEED_SALT)` with the salt `0x4d41_5443_485f_5345`
  ("MATCH_SE"). Spawn and pickup placement reads only the pristine generated level, so every
  peer derives the same `MatchSetup` from the share code and rule set.

  `ls-worldgen` draws no PCG streams: its noise and features are integer hashes of the seed,
  and the connection network (generator version 2, `ls_worldgen::network`) draws from a
  `SplitMix64` seeded by its own `Seeds::connect` value, appended last to `Seeds` so the
  earlier derived seeds are unchanged. The Heist site (generator version 3: core vein
  chamber, vein tunnels, extraction caverns; `Network::heist`) draws from a second
  `SplitMix64` seeded with `Seeds::connect ^ 0x4845_4953_545f_5349` ("HEIST_SI"), so the
  version 2 hubs and tunnels stay where they were. Generator version 4 adds three more
  `SplitMix64` streams off `Seeds::connect`: the team 2/3 caverns (`^ 0x5445_414d_4341_5645`,
  "TEAMCAVE"), the upper hub layer of tall levels (`^ 0x5550_5045_5248_5542`, "UPPERHUB") and
  the gravity well sites (`^ 0x4752_4156_5745_4c4c`, "GRAVWELL"), and the asteroid belt draws
  from `SplitMix64(seed ^ 0x4245_4c54_5f47_454e)` ("BELT_GEN"). The Heist mode's collapsing mine
  draws from `Ctx::rng` (key `0x4845_4953_5443_4f4c`, "HEISTCOL").
  (`ls-bots` uses its own stream for bot behaviour; it is not part of the deterministic core.)
- `det::tests::golden_bits` and the RNG reference-vector tests run on native and on wasm32
  (commands in [determinism.md](determinism.md#the-wasm-cross-check)); they must stay
  identical on both.

## Terrain (`ls_math::terrain`)

### Sign convention

The signed distance field is **negative inside rock, positive in open space**; the surface
is the zero level set. `sdf` must be 1-Lipschitz (a true distance or a lower bound on it),
because the default raycast sphere-traces it.

### Terrain distance: bound vs. contact estimate

`sdf` (and `ls_sim::terrain::world_sdf`, which adds the solid level bounds) is a **lower
bound** on the distance, not the distance: the cave generator's noise fields report about
0.3 of it (noise divided by its worst-case slope `NOISE_LIPSCHITZ = 3.6`), while boxes,
planes and crater/add-rock spheres are exact. Code uses it in two ways:

- **Sphere tracing and "is it clear?" proofs** use the bound as is: stepping by it never
  crosses the surface, and `d >= r` proves a sphere of radius `r` clear. Projectile terrain
  hits are sphere-traced rays (exact at the hit; a projectile's radius only applies to ships
  and entities).
- **Sphere contact** (ships, debris, decoys: `ship::move_sphere_with`; paint touching;
  the near-miss scrape gap) uses the first-order estimate `d / |grad d|`
  (`ls_sim::terrain::surface_estimate`, `sphere_contact`, `sphere_contact_distance`), but
  only when the bound is below the test's reach (radius plus margin), so open flight costs one
  evaluation. The gradient is one central difference (`NORMAL_EPS`, 6 evaluations) that also
  gives the contact normal; the slope is clamped to `[MIN_CONTACT_SLOPE = 0.2, 1]` (never
  below the bound), and inside rock (`d <= 0`) the bound is used. Plain IEEE ops and `sqrt`
  only (deterministic, checked on wasm32 by `ship::tests::bound_field_contact_golden_hash`).
  A hull at contact sits within about 0.01 u of its radius from the true surface in cavern
  worlds (`crates/ls-game/tests/contact_fit.rs`).
- Bot navigation (`ls-bots`, the clearance grid in `nav.rs`) keeps the bound: conservative, bots stay out of
  gaps a human can now fly through.

A terrain that adds a new field must keep it 1-Lipschitz; it does not have to be exact.

### Shell layer (The Squeeze)

A mode can add a solid shell to the terrain: `ls_sim::ShellSphere { center, radius }`, rock
everywhere outside the sphere, field `radius - |p - center|` (exact, 1-Lipschitz, negative
in its rock). A terrain with a shell answers `sdf` as `min(terrain, shell)`, so ships,
projectiles, debris and raycasts treat it like rock.

- The world sets it at the start of every tick: `SimTerrain::set_shell(mode.terrain_shell(state,
  tick))` (`ls_sim::modes::ModeModule::terrain_shell`; `None` in modes without walls).
  `SimTerrain::set_shell` defaults to ignoring it; `ls_sim::ShelledTerrain<T>` is the reference
  wrapper (tests, tools) and `ls_game::GameTerrain` implements it for real levels. The Squeeze's
  own rules (crushing, swallowed ships) do not depend on the terrain implementing it.
- It is a runtime layer, not a `TerrainEdit`: not logged, not on the wire, not a generator
  change (worldgen golden hashes and share codes stay), and not in `GameTerrain::state_hash`
  (that hashes the chunk store), so peers compare terrain at any time.
- Clients derive it: the shell is a pure function of the replicated mode state and the tick
  (`ls_sim::modes::the_squeeze::ShellSchedule::shell_at` over the `SAFE_ZONE` / `NEXT_ZONE`
  objectives). Zone centres are whole units, so `ls_game::mode::squeeze_shell` snaps the
  quantized marker positions back and gets the server's shell bit for bit;
  `ClientSession::tick` sets it on its terrain for the predicted tick.
- While closing, the shell moves in steps of at most `SHELL_STEP` = 0.5 u of surface travel
  (centre shift plus radius change; quantized progress), so each step changes meshes only in a
  thin band. `GameTerrain::take_dirty_chunks` adds the chunks a shell change since its last call
  can change: those with corners near open space (terrain above -2.5 u, tracked per 8 u block)
  where one of the two shells is within 2.5 u of its surface; `GameTerrain::mesh_chunk` meshes
  a chunk the shell reaches from its padded samples combined with the shell (same surface-nets
  mesher, paint, states and materials; VQP's thin-feature pass is off within
  `ls_worldgen::chunk::EXTRA_THIN_CLEARANCE` = 2.5 u of the shell, where the gaps between wall and rock
  are about to be crushed). The shell's remesh cost is benchmarked by
  `crates/ls-game/tests/squeeze.rs` (8 seeds; p99 per chunk within `P99_BUDGET`, the client's
  per-frame chunk budget); remeshes are spread over frames by the client's chunk loader.

### `TerrainEdit`

```rust
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum TerrainEdit {
    SubtractSphere { center: Vec3, radius: f32 }, // crater
    AddSphere { center: Vec3, radius: f32 },      // add rock
    Paint { center: Vec3, radius: f32, team: u8, color: u8 }, // claim cells, no geometry change
    Surface { center: Vec3, radius: f32, states: u8, until: u32 }, // surface states
}
```

- Edits are applied **in tick order** and logged; late joiners replay the log. Two peers that
  apply the same log to the same share code must end up with identical terrain. The one
  exception is deliberate: a `Welcome` leaves out surface-state edits whose timed states
  expired before the join and can no longer matter (`ls_game::GameTerrain::welcome_log`, see
  [netcode.md](netcode.md#terrain-edit-replication)); the late joiner then has the same
  geometry, paint and scorch, and the same timed states from its join tick on, and counts
  the left-out edits so sequence numbers still agree. Desync hashes compare only that
  (`GameTerrain::state_hash`, time-independent; `state_hash_at(tick)` with the running timed
  states).
- Helpers: `center()`, `radius()`, `changes_geometry()`, `bounds()` (affected `Aabb`), and
  `apply_to_sdf(d, p)`, the reference CSG: subtract = `max(d, radius - |p - c|)`,
  add = `min(d, |p - c| - radius)`.
- `ls-worldgen` owns applying edits to chunks and returning dirty chunks; `ls-net` owns the
  wire encoding (serde derives are for RON/debugging, not the hot path).
- `radius` is in u. The design doc gives crater sizes as **diameters**, so weapon data
  stores `crater_radius = diameter / 2` (e.g. the 2 u Bolt Rocket crater is
  `crater_radius: 1.0`).
- `Surface` sets surface states on the surface cells whose centre is within `radius` (the
  query `GameTerrain::surface_states_near` instead counts every 1 u surface cell that
  overlaps the query sphere, so a ship scraping a wall finds the state of the cell under it).
  Timed states: for every timed bit in `states` (`ls_math::SurfaceStates`: `HOT` 1, `CHARGED`
  2, `GLOW` 4; `SurfaceStates::TIMED` = 7) the cell's expiry tick becomes `until` (absolute
  simulation tick; `0` clears). A timed state is active while `tick < until`; the cell's
  other states are kept. Default durations (design doc): hot 10 s, charged 15 s, glow 30 s
  (`SurfaceStates::DEFAULT_TICKS`, `TerrainEdit::surface_for_default(center, radius, state,
  now)`). The edit carries the expiry, not a duration, so peers that apply it late
  (snapshots, late-join replay) agree. Charged cells drain 5 energy/s from ships scraping
  them (simulation rule; the query is `GameTerrain::surface_states_near`).
- **Scorch** (`SurfaceStates::SCORCH` = 8) is permanent: a `Surface` edit with that bit
  scorches its cells for the rest of the match (`until = 0` clears it instead; only a crater
  that removes the surface also removes the mark). Queries report it next to the timed states
  that are running; meshes carry it in `states` (bit 8). Scorch trails and marks use it instead
  of long-lived `HOT` edits: `TerrainEdit::scorch(center, radius, now, hot_ticks)` scorches and
  heats for `hot_ticks` (0: scorch only, `until = u32::MAX`); `ls_sim::Ctx::scorch` skips
  already scorched spots. Other bits (16 and up) are ignored.
  `TerrainEdit::without_expired_states(now)` is the part of an edit that still matters once
  its timed states expired (the scorch bit, or nothing).
- `Paint.team` is the simulation team (0-based): 0-3 in team modes; in free-for-all modes
  (`teams: 0`) the painting ship's side id (`ShipState::team`, 0-253). `255`
  (`ls_worldgen::NO_TEAM`, `ls_sim::NO_PAINT`) means unpainted; a paint edit with team 255
  erases. The same ids appear in `PaintCoverage.team_cells` (teams 0-3), in mesh vertex
  `teams`, and in the web client's `MeshData.team`. A crater clears paint and surface states from cells that stop being
  surface.
- `Paint.color` is the effect colour stored with the team (`ls_math::terrain::PAINT_*`):
  `PAINT_PLAIN` 0 (no effect: generic weapon paint), `PAINT_RED` 1 (bouncy), `PAINT_BLUE` 2
  (slippery), `PAINT_YELLOW` 3 (sticky); other values are stored as plain
  (`paint_color`), and the wire carries 2 bits. Painting over replaces team and colour.
  Paint the Void scoring counts teams only. Ships react to the colour under them through
  `TerrainQuery::paint_colors_near` (M2 decision: red rebounds at 0.9 restitution, blue has no wall
  friction and keeps the speed, yellow holds ships to 40% of their speed caps; numbers in
  `data/ships/*.ron`, see [arsenal-framework.md](arsenal-framework.md#ship-types)).

### Terrain strength (`ls_worldgen::material`)

Rock has a material per region: `Material::Weak` (id 0), `Rock` (1), `Hard` (2), from a
Voronoi partition with one hashed site per 24 u cube (`MaterialField::new(world_seed)`; about
30 % weak, 45 % rock, 25 % hard). It is a pure function of the seed and position, separate
from the SDF (it does not change the generator golden hashes; a unit test pins it on native
and wasm32). The ids and multipliers are contract constants in `ls_math::terrain`
(`MATERIAL_WEAK`/`ROCK`/`HARD`, `material_crater_scale`: weak 1.4, rock 1.0, hard 0.6), so
weak rock breaks first and repeated fire wears through hard rock slowly. The simulation does
the scaling: `ls_sim::Ctx::crater` multiplies the radius by the scale of the material at the
centre (read through `SimTerrain::material_at`; `GameTerrain` answers from the field), and
`Ctx::crater_exact` does not (Tectonic Charge collapse zones keep the design-table size).
Every terrain applies and logs edits verbatim, `Event::TerrainEdit` carries the edit as
applied, and the log and the wire carry the scaled crater. Test terrains (`BoxRoomTerrain`,
...) are ordinary rock everywhere (the `SimTerrain::material_at` default).

A game mode may override the material in a region (`ModeModule::material_at`, read by the
world before the terrain's answer, from the replicated mode state, so every peer agrees):
Heist makes the core vein's knot hard rock and, for `collapse_secs` after the core is mined
free, the vein chamber region weak rock (`ls_sim::modes::heist`).

### `RayHit`

```rust
pub struct RayHit { pub point: Vec3, pub normal: Vec3, pub distance: f32 }
```

`normal` is unit length and points into open space; `distance` is measured along the
normalized ray direction.

### `TerrainQuery`

```rust
pub trait TerrainQuery {
    fn sdf(&self, p: Vec3) -> f32;
    fn normal(&self, p: Vec3) -> Vec3;                       // default: central differences
    fn raycast(&self, origin: Vec3, dir: Vec3, max_dist: f32)
        -> Option<RayHit>;                                    // default: sphere tracing
    fn bounds(&self) -> Aabb;                                 // outside counts as solid
    fn sphere_overlap(&self, center: Vec3, radius: f32) -> bool; // default: sdf(center) < radius
    fn paint_colors_near(&self, center: Vec3, radius: f32) -> u8; // default: 0 (no paint)
}
```

- `paint_colors_near` returns the paint colours (bit set `1 << PAINT_*`) of the painted
  surface cells overlapping the sphere; the ship flight model reads it
  (`ls_sim::simulate_movement`), so every terrain a ship flies through must answer it the same
  way on every peer (`ChunkStore`, `GameTerrain` and `ls_sim::PaintedTerrain` do; test
  terrains without paint report none).

- Only `sdf` and `bounds` are required; implementers may override the rest with faster exact
  versions as long as results stay deterministic.
- `raycast` normalizes `dir` (a zero direction never hits), searches `t` in `[0, max_dist]`,
  and returns distance 0 if the origin is already inside rock.
- The trait is object safe (`&dyn TerrainQuery` works).
- Tuning constants: `NORMAL_EPS = 1/512`, `HIT_EPS = 1/1024`, `MAX_TRACE_STEPS = 512`.
  Free functions `sdf_gradient` and `sphere_trace` are exported for reuse.

### Test terrains

| Type | Shape | Use |
| --- | --- | --- |
| `PlaneTerrain` | Rock below a plane (`PlaneTerrain::floor(y, bounds)`), analytic raycast | Simple collision and flight tests |
| `BoxRoomTerrain` | Open box room (`BoxRoomTerrain::centered(size)`), rock outside, edits applied with `apply(edit)` | Wall collisions, craters, `AddSphere` obstacles, paint logging (`paint_log()`) |
| `ls_sim::AnalyticReshape<T>` | Any `SimTerrain` that answers `reshape_sample` analytically: Enclosure moves the surface `0.15 x delta` u into the open, Density adds 12 u-grid pillars; solid outside the bounds shrunk by 2 u | The Architect's tests and replay (no generator) |

### Reshape sampling (`SimTerrain::reshape_sample`, M4)

```rust
fn reshape_sample(&self, slider: u8, delta: i8, points: &[Vec3], out: &mut Vec<f32>) -> bool;
```

The Architect's reshape strokes ask the terrain for the field its level's generator gives at
`points` with world slider `slider` (`ls_sim::terrain::reshape_slider`, share-code order:
Enclosure 0, Density 1, Verticality 2, Gravity Chaos 3, Palette 4, Absurdity 5, Instability 6)
moved by `delta` (clamped to 0..=100). `false` with `out` empty: no generator (the default),
Verticality (the level box would change) or no change after the clamp. `ls_game::GameTerrain`
builds `Generator`s of the same seed, archetype and box with the slider moved (cached, at most
`RESHAPE_CACHE` 4) and returns `Generator::sample`, so every peer would get the same values;
only the server calls it (strokes are planned when `World::architect_action` accepts them,
and only their ordinary `AddSphere` / `SubtractSphere` edits travel). `TerrainEdit` is
unchanged.

The real implementation (`ls-worldgen`'s chunk store) implements the same trait, so
`ls-sim` code written against the test terrains runs unchanged against generated worlds.
`ls_game::GameTerrain` wraps it and also implements `ls_sim::SimTerrain` (`apply_edit` plus
`paint_coverage`); it logs every edit it is handed, so the log index is the edit's sequence
number on the wire.

## Chunk meshes (`ls-worldgen` -> `ls-wasm` -> web client)

`ls_worldgen::Mesh` holds `positions: Vec<[f32; 3]>`, `normals: Vec<[f32; 3]>`,
`indices: Vec<u32>`, `teams: Vec<u8>` (one paint id per vertex, see `Paint.team`),
`colors: Vec<u8>` (paint colour id per vertex, `PAINT_*`, 0 where unpainted),
`states: Vec<u8>` (surface state bits per vertex: timed states active at the chunk store's
display tick, `GameTerrain::advance_to`, plus scorch 8) and `materials: Vec<u8>` (material
id per vertex; filled by the `ChunkStore` meshers), `material_weights: Vec<[u8; 2]>` (display
blend weights of weak and hard rock per vertex, 0..255, filled with `materials`:
`MaterialRegion::blend_weights` = `0.5 + (d_other - d_m) / MATERIAL_BLEND_RAMP`, clamped, from the
distances to the nearest material sites, so it is continuous across material borders and equal
on vertices two chunks share; client visuals only, not hashed) and `ao: Vec<u8>` (baked ambient occlusion
per vertex, 255 = open, 0 = fully occluded; surface nets only, empty for dual contouring).
`Mesh::hash` covers colours and states only when a vertex has one, and occlusion when the mesh
carries it.
Surface-nets vertices lie on the collision surface (`ChunkStore::eval`): each mass point is
snapped by one Newton step (tricubic grid interpolation, the exact field at creases); the
normals are the smooth grid gradient (continuous across cells and chunks). Thin open features
of true distance fields (carved bores up to about 1.5 u across, e.g. Fusion Charger channels)
are found as ridges of the corner values; rock corners next to them count as open for the
topology, and their vertices go onto the exact surface (exact normal and occlusion) and then
up to 0.35 u into the rock by the chord sag, so the drawn bore is as wide as the flyable one
(`ls_worldgen::mesh` `thin_air`, `fit_thin`; `tests/thin_tunnels.rs`). Shared border
vertices carry bit-identical positions, normals and occlusion in both chunks. A chunk's
`SampleGrid` holds corner values with a 4-corner halo (`GRID_HALO`) read from the neighbouring
chunks; meshing a chunk generates its in-level neighbours.
Vertices are in world space and faces are counter-clockwise seen from open space. Each
surface-nets quad is split along the diagonal whose two triangles fold less against their
vertex normals (`split_quad`; the fixed diagonal left folded, culled triangles at saddles,
thin fins and bore rims). `ls-wasm`
hands the client a `MeshData` (`web/src/renderer/mesh.ts`) by flattening only:
`positions` and `normals` as `Float32Array` (xyz triples), `indices` as `Uint32Array`, and
`teams` as the `Uint8Array` field `team` with values unchanged; `states` travel as the
optional `surface` field, `materials` and `colors` through `ChunkMesh.materials()` and
`ChunkMesh.paintColors()` (unknown colour ids become plain), the material display weights
through `ChunkMesh.materialWeights()` as the optional `MeshData.materialWeights` (two bytes per
vertex), occlusion through `ChunkMesh.ao()`
as the optional `MeshData.ao` (`Uint8Array`, one byte per vertex; the terrain shader darkens its
light by it, VQ3b). The web client packs the first ones into
one `u32` terrain vertex attribute (`web/src/renderer/shaders/frame.ts`): bits 0-7 paint team (255
unpainted), bits 8-15 surface states, bits 16-23 material + 1 (0 unknown), bits 24-31 paint
colour; without the optional layers the packing is the M1 one. For terrain chunks the client
also builds two `unorm8x4` per vertex (`web/src/renderer/terrainBlend.ts`): AO, weak rock, hard
rock and paint coverage, then hot, charged, glowing and scorched, as one-hot weights blurred over
the mesh edges near borders (vertices within 1.5 u of a chunk face keep their own values, so
both chunks agree on shared vertices), and dilates the paint team and colour onto unpainted
vertices next to paint; the shader sharpens the interpolated weights into organic borders
(renderer.md "Terrain"). Coloured paint draws a
per-effect pattern (red stripes, blue waves, yellow dots) in a dark shade of the team colour,
so neither the effect nor the owner relies on hue alone. The client renders with back-face
culling and `frontFace: "ccw"`.

## Share codes

`LS` followed by exactly 26 Crockford base32 symbols (130 bits), printed as
`LSab-cdef-ghij-klmn-opqr-stuv-wxyz` (34 characters). Decoding ignores case, dashes and
whitespace and reads O as 0 and I/L as 1. `ls_worldgen::ShareCode` is the reference.

Generator version 4 layout (M4): version u8, archetype 3 bits (`ls_math::level::Archetype`
index: 0 classic, 1 asteroid belt; append only), seed u64, the seven sliders packed as one
base-101 number in 47 bits (enclosure most significant, `Sliders::to_array` order), CRC-8
(poly 0x07, init 0) over the 122 bits before it. Versions 1-3 used version u8, seed u64,
7 sliders x 7 bit, CRC-8, 1 pad bit; the version field (first 8 bits in both layouts) picks
the layout, so old codes still decode and `Generator::from_code` refuses them by version.
The web start screen checks the format in TypeScript (`web/src/ui/shareCode.ts`) and then
decodes the code, checksum and generator version through `ls-wasm`'s `checkShareCode`;
`web/src/renderer/atmosphere.ts` `decodeShareCode` mirrors both layouts for the sky and grade.

## Levels (`ls_math::level`)

Types the generator produces and the simulation and client read (M4, generator version 4):

- **Level box** (`ls_worldgen::level_size_chunks`): classic levels take one of five boxes by
  Verticality (`BOX_SHAPES`: 0-19 `[10, 2, 10]`, 20-39 `[9, 3, 9]`, 40-59 `[8, 4, 8]`,
  60-79 `[7, 5, 7]`, 80-100 `[6, 7, 6]` chunks); belt levels `[10, 3, 10]`. Readers take the
  real bounds from the generator (`Generator::bounds`) or `Welcome`'s quantization bounds,
  never a 256 x 128 x 256 constant.
- **`WellSite`** (`Generator::gravity_wells`, `MatchSetup::wells`): `pos` (core centre),
  `core_radius` (rock), `hollow_radius` (open space kept around the core), `strength` in 0..=1
  (Gravity Chaos / 100: the share of the rules' largest pull), `range` (u, where the pull has
  tapered to 0; 20 + 20 x Gravity Chaos / 100), `kind` (`Core` in caverns and mines,
  `Floating` in open sky, `Shepherd` on belts). Classic levels: none at Gravity Chaos 0, else
  `1 + slider / 15` (at most 7) where they fit, at least 30 u apart, at least 40 u from every
  spawn cavern (the network's end hubs and the team 2/3 caverns), outside the Heist vein,
  with the core at least `core_radius + TUNNEL_RADIUS` from every network centre line;
  `ls_game::setup` keeps every spawn point at least 40 u from every well. Placement draws from
  `SplitMix64(Seeds::connect ^ 0x4752_4156_5745_4c4c)` ("GRAVWELL"). The force law lives in
  `ls-sim` (gravity, A4).
- **`BeltSite`** (`Generator::belt`, `MatchSetup::belt`; belt levels only): `center` (on the
  vertical axis, in the belt plane), `inner_radius` 95, `outer_radius` 145, `half_thickness`
  8-18 (Verticality), `cocoon_radius` 30, `exit_radius` 6, gates from `gate_inner_radius` 87 to
  `gate_outer_radius` 153 over the full height, `slots` (8, slot k 3 degrees past gate k at
  radius 120, facing prograde), `pickup_points` (3 per wedge, wedge-major), `boulders`
  (`BoulderOrbit`: radius, height, phase, angular speed, size, tumble; positions are a pure
  function of the tick, `BoulderOrbit::pos_at`). Azimuth is measured about +Y with the
  right-hand rule (0 along +X, 90 degrees along -Z); increasing azimuth is prograde
  (counter-clockwise seen from above). Gate k is the half-plane at azimuth k x 45 degrees
  (`BeltSite::crosses_gate`). `BeltSite::shelter_distance` is the signed distance to the belt
  slab or the cocoon (radiation reads it).
- **Belt symmetry**: the generator builds one 45-degree wedge from
  `SplitMix64(seed ^ 0x4245_4c54_5f47_454e)` ("BELT_GEN") and copies it by rotation about the
  axis (8-fold) and by mirroring in the belt plane. The generator field is symmetric within
  1e-4 u (rotation constants through `ls_math::det`); voxel meshes of rotated wedges may differ
  by less than a cell.

## World physics (`ls_sim`, M4)

Rules and the reasons behind them: [moods-and-world.md](moods-and-world.md#world-physics). Numbers live in
`data/world/*.ron` (embedded, in the data hash). Every system is inert when its input is off
(no wells, Instability 0, no monochrome, no belt, world +Y up): the state hash then skips its
state, so pre-M4 replays keep their hashes.

### `MatchSetup` fields (filled by `ls_game::setup`)

| Field | Meaning |
| --- | --- |
| `wells: Vec<ls_math::level::WellSite>` | Static wells (generator sites, a belt's shepherd moons; A1, "Levels") with their own `strength` (0-1) and `range` |
| `belt: Option<ls_math::level::BeltSite>` | The asteroid belt of a Belt archetype level (A1, "Levels"); `None` on classic levels |
| `gravity_chaos: u8` | Gravity Chaos slider; 0 turns the static wells off |
| `monochrome: bool` | Palette >= `pigment::MONOCHROME_PALETTE` (80): pigment pickups. Last Color Standing is monochrome anyway |
| `instability: u8` | (M3) Instability slider: crater scale, strain, cave-ins; Tectonic crack reach |
| `routes: Vec<Vec<Vec3>>` | (M4 B3) Duck parade routes: the network's shortest hub-to-hub centre-line polylines from each low-x hub to each high-x hub (`ls_game::setup::network_routes`, at most 4, duplicates dropped); empty on belt levels (the parade circles the ring) and in test rooms (it then crosses between the two spawn points farthest apart). Clients build the same setup from the share code, so event obstacles are predicted exactly |

### Kinematic obstacles (`ls_sim::obstacle`, M4 B3)

Spheres moved by a pure function of the tick and replicated state (Duck parade's ducks;
Belt Up's boulders share its contact rule, `obstacle::push_boulders`, evaluated per ship from the orbits instead of a per-tick list). The running event's `EventModule::obstacles` lists them
(`director::obstacles(view, seed, tick, setup)`); `World::step` collects them at the start of
each tick and the client predictor computes the same list. They ignore rock, **push ships**
(`obstacle::push_sphere`, after the ship's movement: out along the centre line unless that puts
the ship deeper into rock, and the velocity toward the obstacle becomes the obstacle's; a
`Contact` per overlap with the closing speed) and **absorb projectiles** (the swept path entering
one removes the projectile without its hit hooks: no damage, crater or explosion; an `Impact`
event and a `CueKind::EventHit` cue). `ObstacleKind` ids: Duck 0 (append only).

### Gravity wells (`ls_sim::gravity`, `data/world/gravity.ron`)

- Force law per well: `a = G d / (r^2 + s^2)^1.5 * (1 - r^2 / R^2)^2` toward its centre (`d` =
  centre - point, `r = |d|`, softening `s` = 3 u, zero beyond the range `R`), `G = peak * s^2 /
  0.38490018` so the untapered law peaks at `peak` (u/s^2) at `r = s / sqrt 2`. Only `sqrt`.
- Static wells: `peak = max_peak_accel (12 u/s^2, 40 % of the Tinker's per-axis thrust
  acceleration) x site.strength` (clamped to 0-1; the generator sets Gravity Chaos / 100), `R =
  site.range` (the generator's 20-40 u); none at Gravity Chaos 0.
- Dynamic wells (`DynamicWell { key, pos, peak_accel, range, start_tick, end_tick, owner }`):
  added by modules (`Ctx::add_well`, `Command::AddWell`, `World::add_well`), active for
  `start_tick <= tick < end_tick`, dropped after `end_tick`, removed early by key
  (`Ctx::remove_well`). They pull everyone, their owner too. Hashed. The Paperweight (M4 B7)
  adds one per landed stone: key = its projectile id, from the tick after it lands for 6 s,
  range 16 u, peak 9 u/s^2 (30 % of the Tinker's thrust), on the `ls_net::well_state` grid.
  Its expiry leaves a lump of weak rock (`AddSphere` plus a rubble region, `Command::WeakRock`,
  in the Instability state's rubble list).
- Sum: statics in order, then active dynamics in order (`WellField::accel_at`). The total on a
  ship is clamped to `ship_clamp` (0.4) x its type's `thrust_accel`; on debris and projectiles to
  `body_clamp` (12 u/s^2).
- Who is pulled: ships (in `simulate_movement_env`, see below), debris (pull added before its
  physics step; pulled debris rests only in rock contact), and projectiles whose weapon data says
  `gravity: true` (all ordnance and the Seed Grenade; not stuck ones) before their swept move.
  Energy bolts and kinetic rounds fly straight.
- Ships (`ls_sim::ship::MoveEnv { gravity, up, drift_secs }`, `simulate_movement_env`; the
  predictor must call it with the same environment: `WellField::move_env(pos, tick, tuning,
  up)` at the ship's position before the move): per local axis, with input (or on slippery
  paint) the pull is added after the axis step; without input the dampers aim at the drift speed
  `g * drift_secs` (1 s, at most the cap) instead of 0, so an idle or coasting ship falls toward
  a well and thrust (at least 2.5x the clamped pull) always escapes. `MoveEnv::DEFAULT` (no pull,
  +Y up) is the M3 flight model bit for bit.

### Event drone network (`ls_sim::events::drone::NavGraph`, M4 B2)

Static level data, not hashed: the connection network's hub caverns and tunnel centre lines
(`ls_worldgen::Network::hubs`, `tunnel_paths`) as a graph, entered from the team spawn caverns
(`team_hubs` 0-3). `ls_game::setup::nav_graph` builds it from the generator and `build_match`
(server rooms) and the practice core hand it to `World::set_nav_graph`; worlds without one (belt
levels, tests) have an empty graph and the drones fly straight at their goal. Equal points are
one node; a tunnel end that is not a hub joins the nearest other centre line within 8 u.
`next_waypoint` attaches both ends to the nodes and centre-line points they see (sphere tracing
with the drone radius + 0.3 u), runs Dijkstra (ties to lower node indices) and pulls the string
over the next three points in sight. Every peer that runs the simulation must give it the same
graph (the server and the offline practice do; clients only predict their own ship).

### The level's up (`World::up`)

World +Y unless an event turns it (`World::set_up`, Bored level). Horizon assist levels the
roll against it (`MoveEnv::up`; +Y keeps the M3 arithmetic). Hashed when not +Y. Level hiccups
and Hat rain follow it; cave-in rubble hangs from the first rock along it.

### Instability (`ls_sim::instability`, `data/world/instability.ron`)

- Crater scale: `Ctx::crater` multiplies by `1 + 0.4 * instability / 100` after the rock
  strength (exactly 1 at 0). `Ctx::crater_exact` and `Ctx::crater_material` (Tectonic cracks,
  whose reach Instability already sets) are not grown.
- Strain: every applied `SubtractSphere` adds `4/3 pi r^3 x factor(material at the centre)`
  (weak 1.5, rock 1, hard 0.5) to its cell `floor(p / 16 u)`, with a strain-weighted centre;
  every 60 ticks all cells lose 3 %. A cave-in's own edits add none.
- Cave-in: when no cave-in is pending and the last one started 8 s ago or more, the cell with
  the most strain at or over `threshold(i) = 35 x (100 / i)^0.18` (infinite at 0) is taken; its
  centre gets a `CaveInWarning` cue and the rock comes down 90 ticks later: a hollow
  (`SubtractSphere`) above the first rock along `up` within 24 u, 5-9 `AddSphere` rubble spheres
  (1.5-3 u) hanging from it, 4-8 debris, 20 damage without attacker to ships within 3 u of the
  rubble. Never within 24 u of a spawn point, in the Heist chamber or within 6 u of an extraction
  zone, nor without a ceiling in reach. Rubble overlapping a ship (+1 u) is left out, and for
  every ship within 14 u of the rubble a best-first flood fill on a 1 u grid must reach open
  space 14 u away with the rubble if it could without (else the rubble nearest that ship is
  dropped until it can).
- Rubble regions (`RubbleSphere`) are weak rock for the simulation's material queries (the mode's
  material override first, then rubble, then the terrain); the last 512 are kept. Strain cells,
  the pending cave-in, the last cave-in tick and rubble are hashed.

### Pigment (`ls_sim::pigment`, `data/world/pigment.ron`)

- Pickups at the level's pickup points (beside the weapon pickups) on monochrome levels and in
  Last Color Standing, as the rule set's `pigment_pickup` says (`RuleSet::pigment_pickup`, rule
  set code format 5; `None`: none): `max(min_on_map, ceil(players in play / players_per_pickup))`,
  at most one per point, respawning `respawn_secs` after it was taken (built-in rule sets: 1 per
  4, at least 2, 30 s; Last Color Standing 45 s).
  A taken pickup respawns at a free point chosen by the `PIGMENT` key RNG.
- Taking one: `ShipState::pigment_until = tick + 40 s` (hashed only when non-zero), unless the
  mode's `on_pigment` hook takes it (Last Color Standing: +17 colour, capped at the start
  colour). A pigmented attacker's damage is x1.25 (before friendly-fire scaling and shields).
  A pigmented ship that dies drops a splash pickup (`point: None`, its side) for 15 s.

### Radiation (`ls_sim::radiation`, `data/world/radiation.ron`)

On levels with a belt only. Signed distance `d` to the shelter: the belt (an annulus of
rectangular cross-section) or the cocoon sphere, `BeltSite::shelter_distance` (see "Levels"). Rate (hull/s): 0
for `d <= -deep`, `surface_rate x (1 + d / deep)` inside, `min(surface_rate + slope x min(d, knee)
+ far_slope x max(d - knee, 0), cap)` outside (`data/world/radiation.ron`, tuned by C5's Belt
Up time trials: `deep` 4, `surface_rate` 0.8, `slope` 0.2, `knee` 4, `far_slope` 0.6, `cap` 7,
so skimming 4 u off the belt costs 1.6 hp/s and open space 6 u out 2.8 hp/s); times the mode's
`radiation_scale` (default 1). Applied to living ships every tick as hull loss past shields and
gadgets; at 0 hull the ship dies without a killer (`Killed { killer: None }`). No `Damaged`
events (the HUD reads hull and `ls_sim::radiation::dose_rate`). Belt Up scales it by its rule
set's `radiation_scale` while racing and 0 in the start lights and heat results; clients get the
same scale from `ClientSession::radiation_scale` (rule set plus the race phase).

### Drifting boulders (`ls_sim::obstacle`, `data/world/boulders.ron`)

On levels with a belt only: `BeltSite::boulders` (`BoulderOrbit`, position a pure function of
the tick, never replicated). After its movement (and the event movement effects) every living
ship sphere is pushed out of the boulders it overlaps (`obstacle::push_boulders`: onto the surface,
the inward velocity relative to the boulder reversed with restitution 0.3); the client predictor
applies the same push, so contacts never cost a correction. A contact faster than 8 u/s along the
normal deals 8 damage without a killer (server only). Projectiles end on a boulder
(`obstacle::boulder_hit`, before ship, entity and terrain hits when nearer): an `Impact` event
without target, and ordnance with splash detonates (`Command::Splash`) without a crater.

### Belt Up race (`ls_sim::modes::belt_up`)

Racers in join order take slots `round(i x 8 / n)`, shifted by one wedge per heat. A gate counts
when the racer's movement segment from its position at the end of the last tick crosses it
prograde (`BeltSite::crosses_gate`, gates in order, own gate last; teleports count); after the
lap the swept segment reaching the exit sphere finishes. A respawn after a death is at the slot
pose of the last gate passed (`slots[(slot + gates) % 8]`), with the hull at that gate (at least
`hull_floor_percent`). Bumps (`ModeModule::ship_contact`, pairs in id order after all ships
moved): along `b - a`, approach `max((va - vb) . n, 1)`, relative speed change `(1 +
bump_restitution) x approach`, split by mass, each ship's change capped at `bump_max_speed`,
once per pair per `bump_cooldown_secs`. Belt pickup points (wedge-major) share their rolls per
index in the wedge (`ModeModule::pickup_group`, key from the heat and the index, seeded on
`RNG_STREAM_PICKUPS` with the match seed). `Command::ResetRound` (next heat) removes projectiles
and dynamic wells, rolls the pickups again and respawns every ship in play. The race
(`RaceState`) is part of the state hash.

## Game data ids (`ls-sim`)

Every peer derives these from the same embedded data (the data hash in the handshake makes
sure it is the same data); details in [arsenal-framework.md](arsenal-framework.md).

| Id | Definition |
| --- | --- |
| `WeaponId` | Index in the weapon table sorted by weapon id (28 built-in weapons: `bolt_rocket` 0 ... `paperweight` 11 ... `tectonic_charge` 27; a new weapon shifts the ids sorted after it, so every replay hash changes with it); travels as projectile `kind`, ship flag bits 10-14, `InputCmd::weapon_select - 1` |
| Weapon registry order | `weapons::registry::MODULES`, design-doc order; rule set codes index it (append only) |
| `GadgetId` | Index in the gadget table sorted by id (`cloak` 0, `decoy` 1, `shield` 2); registry order (`shield`, `cloak`, `decoy`) is the rule set code order |
| `ShipType::index` | Skitter 0, Tinker 1, Hauler 2, Tug 3 (wire, rule set codes) |
| `VisualId` | Index in `VisualTable::new(weapons, gadgets)`: 8 built-ins, then 2 per weapon (projectile, pickup), then 1 per gadget |
| Entity wire id | `entity id & 0x7fff`, unique among live entities (the allocator skips ids in use) |
| `ReplicatedKind` | Entity `kind` byte: Debris 0, WeaponPickup 1, UpgradePickup 2, GadgetPickup 3, ScrapPile 4, Wreck 5, Decoy 6, Ghost 7, DustCloud 8, Marker 9, PigmentPickup 10 (M4; state `[splash 0/1, side of a splash, 0, 0]`), then the event props of protocol 6 (Drone 11 ... Well 18, [netcode.md](netcode.md)). B3's props (`EntityKind::Prop(kind)`, kinematic, posed by their event every tick): Duck 12 `[index, clearance in 0.1 u, 0, 0]`, Hat 13 `[style 0-7, phase (0 falling, 1 resting, 2 scattered, 3 scattered and resting), 0, 0]`, CatPaw 14 `[phase (0 tell, 1 reach, 2 sweep, 3 withdraw), progress 0-255, face code, claw mode]`, DiscoBall 16 `[light percent, descent 0-255, 0, 0]` |
| `CueKind` | Cue `kind` byte (`ls_sim::behavior::CueKind`); M4 appends `CaveInWarning` 14 (`pos`, `value` = ticks until the rock comes down), `Pigment` 15 (`source` took a pigment pickup at `pos`, `value` 1 for a splash), `EventAnnounce` 16, `StrokeTelegraph` 17, `EventOutcome` 18 (B2: `value` = `EventKind` index << 8 \| outcome byte, see [netcode.md](netcode.md#protocol-6-moods-the-architect-belt-up)), `KillCam` 19 (B3, Tired announcer: `source` killer, `target` victim, `pos` where it died, `value` ticks until the kill-cam starts or 65535 = narrated only) and `EventHit` 20 (B3: an event prop absorbed a shot at `pos`, `value` = its `ReplicatedKind`) |
| `EntityKind` (sim only) | Debris, Decoy, Ghost, DustCloud, Marker, and (M4) `Prop(ReplicatedKind)` for every comedy event prop: drones, mimics, the gossip face (B2) and ducks, hats, the cat paw, the disco ball (B3). `EntityKind::is_event_prop`: the world moves a prop only along its velocity when it is kinematic (B3's props coast between poses, B2's hold still), keeps it at `hp <= 0` for its event and records the destroying shot in `Entity::last_hit`; drones and mimics block projectiles while `hp > 0`. Events pose props with `Command::PoseEntity` (pose, velocity, state bytes, optional module vars; `Ctx::pose_entity` writes a changed copy back). M4 C2 folded B2's `Drone`, `Mimic`, `GossipFace` kinds and `Command::SetEntity` into these (no hash changed) |
| Event awards | `events::Award { kind, player, value }` in `DirectorState::awards` and `MatchResults::awards` (B3: Hat rain's Hat Baron, `value` = hats); on the wire `ls_net::NetAward` in `MatchResultsMsg::awards` |
| Data hash | `ls_sim::data_hash()`: FNV-1a over all embedded `data/` files sorted by path (path, 0, length, bytes without CR), plus `SIM_BEHAVIOR_VERSION` |
| `ModeKind` index | Paint the Void 0, Team Brawl 1, The Squeeze 2, Heist 3, Hot Reactor 4, Last Color Standing 5, The Architect 6 (M4 B4), Belt Up 7 (M4 B6) (append only): rule set code mode index, wire mode kind, `LobbyState::next_mode`; `ModeKind::id` is the module and directory mode id (`the_squeeze`; its rule set file is `squeeze.ron`). Look modes up by index (`ModeKind::from_index`, `modes::module`), not by position in `ModeKind::ALL` |
| Ship `mass` | `ShipTuning::mass` (`data/ships/*.ron`; Skitter 0.7, Tinker 1, Hauler 1.5, Tug 1.1; default 1): read only by Belt Up's bumps (`ModeModule::ship_contact`) |
| `Mutator` index | Instagib 0 (`Mutator::ALL` order, append only; rule set codes) |
| `EventKind` index | Comedy events in `events::MODULES` order (append only): Bored level 0, Tax drone 1, Gravity coffee break 2, Rubber chickens 3, Cat paw 4, Tired announcer 5, Wrong genre 6, Gossip wall 7, Pizza delivery 8, Everything is cake 9, Duck parade 10, Hat rain 11, Customer survey 12, Disco inferno 13, Big head day 14, Moving day 15, Mimic pickups 16, Level hiccups 17; `MoodView::event`, rule set code event-ban bits; `EventKind::id` is the module, data file and `RuleSet::events` key |
| `Mood` index | Calm 0, Bored 1, Grumpy 2, Giddy 3 (append only; `MoodView::mood`) |
| `EventPhase` index | Announce 0, Active 1, Ending 2 (`MoodView::phase`) |
| Event parameter bytes | `MoodView::params` per event, decoded with `ls_sim::events::params` (exact arithmetic, so both ends use the decoded value): Bored level bytes 0-2 the up at the announce and 3-5 the turn axis (`pack_dir`: signed 1/127 steps; `BoredLevel::up_at`), Level hiccups bytes 0-2 the up to lift along (hiccup ticks: `level_hiccups::hiccup_ticks(seed, active_tick)`), Everything is cake bytes 0-5 the cake wave's origin (`pack_pos`: three `i16` in 1/64 u); the other B1 events use none. Phase changes after a view was taken are deterministic: `MoodView::advanced(now)` is the view tick `now` sees |
| Side ids | Teams 0-3 (`MAX_TEAMS` 4); in free-for-all every ship its own side 0-253 (`MAX_FFA_SIDE`) in `ShipState::team`, `NetPlayer::team`, `NetModePlayer::side`, `ResultRow::side`, `Welcome::team`; 255 = no side (`mode::NO_SIDE`, `ls_net::mode::NONE`); ship flags keep only the 2 low bits |
| Objective kinds | `mode::objective_kind`: `SAFE_ZONE` 0, `NEXT_ZONE` 1, `CORE` 2, `EXTRACTION` 3, `REACTOR` 4, The Architect's `EXIT` 5 (`holder` = architect, `state` = rounds << 4 \| `ROUND_OVER` 1 \| `RUNNERS_WON` 2) and `STROKE` 6 (`state` = stroke kind \| phase << 4, phase 0 telegraph, 1 acting; `timer_end` = the phase's end), `CUSTOM` 255; at most 8 per view (`MAX_OBJECTIVES`) |
| Player mode flags | `mode::player_flags`: `ELIMINATED` 1, `SPECTATOR` 2, `CARRIER` 4, `ARCHITECT` 8 and `FINISHED` 16 (M4, The Architect: the round's architect; a runner through the exit), `HELD` 32 (M4, Belt Up: start lights, death hold, heat results; `move_limits` gives speed scale 0 and no boost) (replicated; `move_limits` reads them, so the predictor applies the carrier's limits). `PlayerMode::is_out` (no ship in play, no respawn) is any of `ELIMINATED`, `SPECTATOR`, `ARCHITECT`, `FINISHED` |
| Architect stroke kinds | `the_architect::StrokeKind` (`ArchitectAction::stroke`, append only): Enclosure+ 0, Enclosure- 1, Density+ 2, Gravity Chaos+ 3, Instability+ 4, Absurdity+ 5, Palette 6, Verticality 7; their dynamic wells use keys `0x7f00 \| stroke id` |
| View flags | `mode::view_flags` (u16): `INSTAGIB` 1, `MONOCHROME` 2, `PAINT_SCORES` 4, `LIVES` 8, `METER` 16 |
| Room and party codes | `R-` / `P-` + 6 Crockford base32 symbols; parsing ignores case and a missing prefix and reads O as 0, I/L as 1 (`ls-server` `rooms.rs`, `party.rs`) |

## Network quantization (`ls-net`)

`QuantConfig::default()` covers the default level box plus a 2 u margin
(`[-2,258] x [-2,130] x [-2,258]` u), ship and entity velocities up to 64 u/s per axis and
projectiles up to 320 u/s (Railspike 270 u/s). The server fills `Welcome.quant` with
`ls_game::convert::quant_config_for(Generator::bounds(), weapons)` (bounds plus 2 u) so
clients always use the real level box. How game state maps onto the wire types (ids, tick
numbering, `ack_input`, status scaling, scores, edit delivery) is specified in
[game-glue.md](game-glue.md#wire-conventions).
`SnapshotHistory::default()` holds 128 snapshots (256 ticks at 30 Hz), covering
`MAX_BASELINE_AGE = 255`; server and client must use the same capacity.
