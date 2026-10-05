# Visual quality plan: first impression

Status: in progress (package status in §3 "Package status"). Trigger: review findings after M2: the FOV feels wrong; openings look passable up close, but the ship does not fit through; the ships look too basic; the effects look dated and sparse; the textures are too simple and switch hard between polygons. Requirement: the first impression must be strong, because players rarely give a game a second chance.

This plan treats visual quality as a first-class track that runs alongside the M3 waves (`docs/milestone-3-plan.md`). It has three parts: findings with evidence (§1), the immediate fix for openings that look passable but block the ship (§2), and a prioritized overhaul as work packages (§3–§5).

## 1. Findings

### 1.1 Openings that look passable but block the ship: the cause is the collision distance, not the FOV

The sim's ship collision (`crates/ls-sim/src/ship.rs`, `move_sphere_with`) treats `world_sdf(p)` as the true distance to the rock: a ship touches when `sdf < radius` and is pushed out until `sdf = radius`. The generator only promises a **lower bound** on the distance (`contracts.md`: "1-Lipschitz (a true distance or a lower bound on it)"). The cavern field is gradient noise scaled by its worst-case slope (`CHAMBER_SCALE = 28 / NOISE_LIPSCHITZ`, `TUNNEL_SCALE = 24 / NOISE_LIPSCHITZ`, `NOISE_LIPSCHITZ = 3.6`, `crates/ls-worldgen/src/generator.rs`). The typical slope is about 1, so the field reports about 0.3 of the real distance. The ship stops against an invisible shell that is 2–3× its radius away from the rock you see.

Measured with a scratch probe (outside the repo) that compares `ChunkStore::eval` (what the sim uses) with the distance to the surface-nets mesh the client draws. It sampled 20 000 points per world in the 3×3×3 chunks around the room centre:

| World (seed, enclosure, density) | median \|∇sdf\| near rock | Visible gap to the wall when a Tinker (r = 0.5) touches: p10 / p50 / p90 | Points where the mesh says "fits" (≥ 0.5 u clear) but the sim blocks |
| --- | --- | --- | --- |
| 7, 50, 50 (caverns) | 0.28 | 1.09 / **1.66** / 2.92 u | 81 % |
| 42, 50, 50 (caverns) | 0.35 | 0.85 / **1.35** / 1.90 u | 35 % |
| 99, 70, 60 (caverns/mines blend) | 0.47 | 0.79 / **0.96** / 1.29 u | 55 % |
| 7, 20, 70 (sky + rocks) | 1.00 | 0.50 / 0.65 / 0.85 u | 8 % |
| 7, 100, 30 (mine shafts, exact boxes) | 1.00 | 0.40 / 0.50 / 0.64 u | 3 % |

Read the table like this: in a typical cave world a Tinker, whose ship is 1 u long, needs a hole about **3.3 u across** (2 × 1.66), not 1 u. A Hauler (r = 0.65) needs about 4.8 u. All four hulls are affected (Skitter 0.4 → median visible gap 1.36 u, Tug 0.55 → 1.92 u). Mine-shaft worlds are fine because their box SDFs are exact. That matches the review finding: openings look passable from up close and are not.

The same bound distance is used everywhere a sphere meets terrain: scrape, paint touching (`paint_touching`), projectiles with a radius (rockets hit an invisible shell early), debris and decoy spheres. Sphere-traced raycasts stay correct, but they take about 3.6× more steps than they would on a true distance.

**The fix works.** Replacing `d` with the first-order distance estimate `d / |∇d|` (only when `d < radius`, so open flight costs nothing extra) brings the visible gap at contact to the hull radius: median 0.49 u for r = 0.5 (p10 0.40, p90 0.54) in seed 7 caverns, 0.50 u in seed 42, 0.45 u in seed 99. Exact-SDF worlds are unchanged.

Second-order contributors:
- **Surface nets on a 1 u grid** draw the rock 0.15–0.4 u from the true surface (world 7/20/70: +0.16 u median, +0.39 u p95). Surface nets also round off convex bumps and box edges (mine shafts: −0.1 to +0.36 u), so bumps that stick into a passage look smaller than they are. §3 VQ3a reduces this.
- **FOV and lack of a size reference.** `web/src/game/camera.ts`: vertical FOV 75°, which is 107° horizontal at 16:9 and 122° at 21:9 (fixed vertical, so ultrawide gets wider). The eye sits at the centre of the collision sphere and nothing on screen shows how big the ship is. A Descent-like game needs a size cue: a hull or nose frame, or a reticle that shows the ship's cross-section at the distance of the surface ahead. 107° is at the wide end and stretches the periphery, which makes nearby openings read larger at the screen edges. The near plane (0.05 u) and far plane (600 u) are fine: the eye never gets closer than 0.4 u to rock.

### 1.2 Ships and props: too basic

- `web/src/renderer/primitives.ts` `shipMesh()`: **8 flat triangles**, a dart. All four ship types (Skitter, Tinker, Hauler, Tug) use this same mesh, scaled by hitbox radius (`scene.ts addShips`). `ShipState.shipType` is available but not used for the look. There is no engine glow, cockpit, lights, panel detail or team livery apart from a flat tint. See `target/browser-smoke/mech-decoy.png`: the decoy reads as a tiny orange arrowhead.
- Projectiles, pickups and wrecks are 8–60-triangle primitives (octahedron bolt, box crate, icosphere orbs) with the same Lambert lighting.

### 1.3 Terrain: simple textures, hard switches between polygons

From `web/src/renderer/shaders.ts` (`TERRAIN_WGSL`) and the screenshots (`practice-scene.png`, `online-rocket.png`, `online-shield.png`, `mech-charge.png`, `mech-decoy.png`):
- **Blocky "texture"**: `grain(p) = hash3(floor(p * 0.5))`, a constant random shade per 2 u cube. That is the Minecraft-like checkerboard on every wall. Hard rock glints use `floor(p * 4)` cubes. `hash3` is `fract(sin(dot(p, k)) * 43758)`, and on GPUs `sin` loses precision at level-scale arguments (up to about 16 000). That causes the diagonal streak and moiré patterns on the big walls in `online-rocket.png`.
- **Hard triangle-shaped colour patches**: the vertex attribute that carries material, paint and surface state is `@interpolate(flat)`, so one vertex decides the material of the whole triangle. Material borders (weak, rock, hard), paint edges and hot or charged patches show up as sawtooth triangles (the light/grey patches in `practice-scene.png`). This is the main "hard switch between polygons".
- **Faceted lighting**: surface-nets vertex normals are the gradient of the trilinear interpolant inside one cell (`mesh.rs`, `trilinear_gradient(&c, l)`). That gradient is not continuous across cells, so neighbouring triangles get visibly different shades on smooth rock.
- **Lighting**: Lambert sun, hemisphere ambient and a camera headlight. No specular, no ambient occlusion, no shadows, no dynamic lights from shots or explosions. Caves are lit like a flat-shaded 90s engine.
- **No LOD popping in practice**: the stream radius is 224 u and exp2 fog (density 0.012) is 95 % opaque at about 173 u, so new chunks appear inside fog. Remeshed chunks (craters) swap in a single frame, which is acceptable once explosions cover them (VQ5).

### 1.4 Output pipeline and effects: dated look, few visual effects

- **No HDR, no tonemapping, no gamma**: the renderer draws straight into the swapchain (`getPreferredCanvasFormat()` is `bgra8unorm`, which is not sRGB) and writes linear lighting values unconverted. Mid-tones come out too dark and muddy, and anything brighter than 1 clips to flat white (emissive is `color * 1.5`).
- **No anti-aliasing** (sample count 1), no bloom, no AO, no colour grading, no motion feedback.
- **"Effects" are scaled meshes**: an explosion is a translucent icosphere (`addEffects`: `sphere` with `opacity 0.6 * strength`), a trail is the bolt mesh stretched along Z, the Leech Arc is two stretched bolts, and the shield is a translucent sphere. There is **no particle system**: no sparks, smoke, fire, debris bursts, muzzle flashes, engine exhaust, impact flashes, dust motes or speed streaks. The screen-space layer (`ui/effects.ts`) does a whiteout, banners and a cloak edge in DOM/CSS.
- **Backdrop**: open space is a flat clear colour (`fogColor` 0.05/0.06/0.09). Open-sky worlds have no stars, nebula or sky gradient.
- **Performance headroom**: the smoke screenshots show 60 fps (vsync-capped) with 150–260 k triangles and 55–110 chunks drawn. The current frame does almost no GPU work, so the budget below is available for the overhaul.

### 1.5 What a modern WebGPU 6DOF arena shooter does (target)

Descent-likes live in dark enclosed spaces, so the look depends on **light**: coloured dynamic lights from every shot and explosion (Descent's signature), emissive materials with bloom, and AO that gives rock its form. For the rest of the bar:
- HDR rendering with filmic tonemapping (AgX or ACES) and sRGB output; MSAA 4× or TAA.
- Bloom on emissives; light colour grading per world type.
- Smooth-shaded terrain with triplanar rock materials: albedo variation and detail normals at 2–3 scales, strata, cavity/AO darkening, and specular on hard rock and metal veins. Smooth blends between materials and paint.
- GPU particles for every event: muzzle flashes, tracers with ribbon trails, impact sparks and dust, fireball and smoke explosions with shockwave and debris, engine exhaust that reacts to thrust and boost, hull-damage smoke, shield ripples and pickup sparkle. Ambient dust motes give motion parallax and a sense of speed.
- Ships of a few hundred to 2 000 triangles each, with distinct silhouettes per class, team livery, glowing engines, cockpit canopy and blinking nav lights.
- Camera feel: sensible FOV with a setting, a slight FOV kick on boost, hit shake and a damage vignette.

Everything above runs well within a 60 fps budget on mid-range GPUs in WebGPU (instanced draws, compute-driven particles, one bloom mip chain).

## 2. Immediate fix: fit and scale (do first)

### VQ0 Contact distance (sim; **not** parallel-safe, touches `crates/ls-sim`)

**Status: done (WIN7, on top of M3 A1).** `ls_sim::terrain::{surface_estimate, sphere_contact, sphere_contact_distance}` (the plan's `contact_distance`, split so `move_sphere_with` gets distance and normal from one gradient). Used by `move_sphere_with` (ships, debris, decoys), `paint_touching` and the scrape gap. Projectile terrain hits are sphere-traced rays (no terrain radius), so they needed no change. Measured with `crates/ls-game/tests/contact_fit.rs` (cavern seeds 7 and 42 at 50/50, seed 99 at 70/60, all four hulls): median gap to the true surface at contact went from 0.87–2.20 u to within 0.003 u of the hull radius (Euclidean p10 at least radius − 0.01 u). A Tinker flies through a 1.2 u tunnel and a Hauler through a 1.5 u tunnel whose walls report 0.28 of the distance. Cost: one Tinker step against a cave wall 3.9 µs (6.3 µs before, the old path evaluated `world_normal` separately and needed more push iterations), 0.6 µs in open flight; contact-heavy 8-ship cave tick p99 0.04 ms (0.05 ms before). `REPLAY_GOLDEN_HASH` is unchanged: the replay arena's field is exact (slope 1), so the estimate equals the bound bit for bit there; the new `ship::tests::bound_field_contact_golden_hash` pins the bound-field path on native and wasm32. Rides on A1's `SIM_BEHAVIOR_VERSION` 5. Contract: `docs/architecture/contracts.md` "Terrain distance". The bot nav follow-up is noted on A5 in `docs/milestone-3-plan.md`. Bots: nav sweep, room play and the arsenal match are green with 0 desyncs; the arsenal match moved to the next share-code seed (`..._0002`), because on the old one no bot happened to drop a mine after the trajectories changed (the old seed fired a single mine before; the seed after next fails the reconcile bound with and without VQ0).

- **Change**: add `contact_distance(terrain, p, d)` in `crates/ls-sim/src/terrain.rs`. It returns `d` when `d >= r_query` (the bound already proves the sphere is clear, so open flight costs nothing). Otherwise it returns `d / max(|∇d|, 0.2)`, using the central-difference gradient that `world_normal` already evaluates (fold the two calls together). Use it in `move_sphere_with` (contact test and push-out `radius - d_est`), `paint_touching`, the scrape gap, projectile-vs-terrain tests with a radius, and debris/decoy spheres. `world_sdf` stays the 1-Lipschitz bound for sphere tracing, so `contracts.md` keeps its rule; add one paragraph there: "sphere contact uses the first-order estimate `d/|∇d|`".
- **Determinism**: `det`-safe ops only (sqrt is IEEE-exact). Bump `SIM_BEHAVIOR_VERSION` and re-bless `REPLAY_GOLDEN_HASH`. **Schedule it with M3 A1**, which already bumps `SIM_BEHAVIOR_VERSION` to 5 and re-blesses, so there is one re-bless window and no extra protocol churn. Either the A1 package takes it, or the lead lands it on WIN1 immediately before A1 starts.
- **Bots**: `ls-bots` navigation and `ClearanceGrid` keep using the bound (conservative), so bots stay safe and humans gain the room. Add a follow-up note to A5 (bot nav cache) so it can switch clearance to the estimate later.
- **Acceptance**:
  - a test in `ls-sim` that builds a ChunkStore (seed 7, sliders 50/50) and probes contact points: median visible gap at contact within ±0.1 u of the hull radius for all four hulls, p10 ≥ radius − 0.15 (no visible clipping into rock);
  - a scenario test that flies a Tinker through a carved tunnel of diameter 1.2 u in a cavern world, and a Hauler through 1.5 u;
  - existing ship tests still pass; replay hash re-blessed with the reason documented;
  - `cargo test -p ls-bots --release` arsenal match unchanged (0 desyncs).
- **Cost**: at most 6 extra SDF evaluations per substep and only while touching rock. Measure with the arsenal match tick p99 (must stay < 4 ms per room).

### VQ1 Camera and scale cues (client; parallel-safe)

- **FOV setting**: switch from a fixed vertical FOV to a fixed **horizontal** FOV (Hor+ clamped so 21:9 does not exceed 115°). Default **100° horizontal** (66.7° vertical at 16:9). Add a slider (80–120°) in the start-screen settings, stored in `localStorage`. Add a boost FOV kick of +4° eased over 250 ms.
- **Size cue**: a minimal view-space **hull frame** (canopy struts and nose silhouette of the selected ship type at the screen edges, drawn after terrain with its own depth range, lit by the scene). Add a **fit reticle**: a thin ring around the crosshair whose screen radius is the ship's radius projected at the distance of the surface straight ahead (one raycast per frame). When the ring is bigger than the opening you are aiming at, you won't fit. The ring fades in only within 12 u of a surface.
- **Files**: `web/src/game/camera.ts`, new `web/src/renderer/hullFrame.ts`, `web/src/ui/hud.ts` (ring), `web/src/ui/startScreen.ts` (setting). Needs a `raycast(origin, dir, max)` export on the ls-wasm `Game`, an additive one-function change in `crates/ls-wasm/src/lib.rs` (shared file, merged after A2).
- **Acceptance**: FOV unit tests (Hor+ math at 4:3, 16:9 and 21:9, clamp); the browser smoke takes the screenshot `fit-tunnel.png` at a fixed pose in front of a 1.2 u tunnel with the ring visible; frame time +0.1 ms or less.

## 3. Visual overhaul: work packages

Rules for every package:
- Never touch `crates/ls-sim`, `crates/ls-net` or `crates/ls-server`. Visuals are client-only and never change replay hashes.
- **Frame budget**, at 1080p on the reference mid GPU (GTX 1660 / RX 6600 / Apple M1 class), measured by VQ8's GPU timestamps: whole frame ≤ **8 ms GPU** at "high"; integrated GPU (Iris Xe class) ≤ **14 ms** at "medium". Each package states its own share below and adds its quality-preset switches to the single `RenderQuality` object (low / medium / high, auto-picked from measured GPU time during the first 5 s).
- **Before/after screenshots**: every package adds its fixed-pose shots to the VQ8 gallery and attaches the before/after pairs to its merge note. The lead sends them for the visual review (see `.claude/memory/next-steps.md`).
- Tests: pure TS logic (packing, maths, effect timelines, presets) gets `node --test` unit tests. Shaders are compiled in the browser smoke run, and the smoke run fails on any WebGPU validation error.

### Priority order and ownership

### Package status (as of the M3 wave C round 1 integration on WIN1)

| Package | Status |
| --- | --- |
| VQ0 Contact distance | Done, on `main` since wave A (see §2). |
| VQ8 Visual QA harness | Done (WIN9), merged on WIN1 with wave B. GPU timings only measured on a high-end desktop GPU; reference-GPU and integrated-GPU (`--power low`) runs are open; VQ3b added the `material-border`, `paint-edge` and `surface-states` scenes. |
| VQ2 HDR core and post | Done (WIN9), merged on WIN1 with wave B. Exposure, bloom and AgX look tuned by eye; visual review open. |
| VQ3a Terrain mesh data | Done (WIN11), merged on WIN1 before B3; worldgen goldens re-blessed together with B3's generator version 3. Meshing costs about 2x per chunk (plan: +40 %). Integration: The Squeeze's shell mesher uses the same snap through `ChunkStore::mesh_surface_nets_min` (milestone-3-plan.md "Wave B integration"). |
| VQ4 Ships and props | Done (WIN10), merged on WIN1 after VQ2. Integration: the object shader edits moved into `shaders/objects.ts`; `shade_model` follows VQ2's colour convention (material literals linearised at build time, the plain part and the instance emissive wash use `emissive_glow`); `Renderer.create(canvas, { quality, legacyModels })`. Engine and nav-light strengths are still the LDR-tuned values (pending review); the wreck's hull type is still inferred on the client. |
| VQ1 Camera and scale cues | Done (WIN5), merged on WIN1 in wave C round 1; see "VQ1 as built". The thin-tunnel open item (1.2 u bores drawn narrower than they are) and the canopy look are closed by VQP. |
| VQ3b Terrain shading (uses VQ3a's AO) | Done (WIN2), merged on WIN1 in wave C round 1; see "VQ3b as built". Integration: dynamic lights (VQ6) now also add a highlight on rock (`light_spec` at the roughness' power, scaled by the Fresnel base). Terrain pass +0.06-0.20 ms on the high-end desktop GPU (estimated 1.8-2.9 ms on the reference mid GPU, at or slightly above the 2.0 ms share); reference-GPU run open. |
| VQ5 Particles and VFX | Done (WIN3), merged on WIN1 in wave C round 1; see "VQ5 as built". ls-wasm gains the client-only hit cue (kind 250). Integration: effects drive VQ6's lights (`Vfx.lightSink` emits muzzle, spark/plasma impact, explosion and ship-death pulses into `LightFx`, which then stops watching projectiles); particles draw after VQ7's sky and shafts. Charge-up effect done in VQP; reference-GPU timing open. |
| VQ6 Dynamic lights | Done (WIN4), merged on WIN1 in wave C round 1. Also retuned VQ4's engine, nav-light and lamp strengths for HDR. Lights owns group 0 bindings 1-3; the sun is not occluded by rock, so lights read best in shade (open). |
| VQ9 Sun occlusion | Done (WIN5), wave C round 2; see "VQ9 as built". Rock blocks the sun (a shadow map over the level, updated only where terrain changes), sealed levels get no sun, caverns with openings get volumetric shafts. Merged on WIN1 in wave C round 2 (The Squeeze's shell casts like rock, so a closing arena loses the sun; pending review). |
| VQ7 Atmosphere and backdrop | Done (WIN6), merged on WIN1 in wave C round 1; see "VQ7 as built" below. Integration: the environment cube and its sampler moved to group 0 bindings 6-7 (VQ6 owns 1-3). Pillars at the hidden walls fade out since VQP. |
| VQP Polish | Done (WIN4), merged on WIN1 in wave C round 2; see "VQP as built". Fusion Charger charge-up, cloak refraction, own Leech Arc beam drawn locally (M3 carried-over item), pillars fading at hidden walls, thin bores drawn at their true width, canopy frame. Mesh golden hashes re-blessed (sdf unchanged); reference-GPU timing open as for the other packages. |
| M3 C1 Mode visuals (on the new pipeline, §4) | Done (WIN2), wave C round 2; see milestone-3-plan.md "C1 as built" and renderer.md "Mode effects". The Squeeze's walls and next zone, Heist's zones, beacons and carrier halo, Hot Reactor's fuse sphere and ring are a new analytic pass (`modeFx.ts`, timed `mode`); core and reactor are VQ4-kit props; events and ambience are VQ5 particles with VQ6 pulses; Last Color Standing is VQ2's monochrome grade with a per-pixel keep mask for the ships. The first-impression pass (live flythrough behind the start screen and lobby, rotating hulls in the ship bay) from §4 is not part of C1 (round 2 schedules it separately). Merged on WIN1 in wave C round 2. |
| D5 Visual polish (M3 wave D) | Done (WIN6); see "D5 as built". Smooth material borders from mesher display weights, quads split against folds, hidden-wall clip, The Squeeze's shell lets the sun through and its wall is clean, ship shadows, own cockpit frame keeps its colour in Last Color Standing. Mesh golden hashes re-blessed. |
| FI First impression (start screen, lobby, ship bay) | Done (WIN3), M3 wave C round 2; see "FI as built" below. Start screen over a live flythrough with a dogfight, lobby flythrough while the mouse is free, hulls turning in the ship picker and the in-game ship bay; reference-GPU timing and visual review open. Merged on WIN1 in wave C round 2; the ship-bay renderer is created without shadows (no second shadow map). |

**VQ9 as built (WIN5):** see [architecture/renderer.md](architecture/renderer.md#sun-occlusion-vq9). The package asked for cheap sun visibility, baked per vertex in the mesher or a shadow map within budget. Chosen: a **shadow map**, because a per-vertex bake cannot stay correct under edits (a crater in a ceiling opens the sun onto floors in other chunks, far beyond `DIRTY_MARGIN`; the bake would need sun rays through the whole level per vertex and cross-chunk invalidation), its 1 u resolution gives blobs instead of shaft edges, and it would cost meshing time that VQ3a already doubled. The mesher is unchanged: no golden hash, no `GENERATOR_VERSION` and no replay hash changes, remesh CPU cost unchanged.
- `web/src/renderer/sunShadow.ts` (`SunShadow`, `Renderer.sunShadow`): one orthographic `depth16unorm` 4096² map from the sun over the level (about 0.09 u per texel), back faces as casters (no acne on lit rock), region = the chunks seen so far snapped to the 32 u grid. Updates only on terrain changes: `setChunk` marks the old and new chunk extent's texel rectangles dirty (merged, at most 6); the next frame clears each rectangle by a scissored full-screen triangle and redraws the chunks overlapping it. Sealed levels (no sky, Enclosure >= 50: the level box encloses everything, also with the walls not casting, checked with a visibility debug view on caves, mines and the default world) skip the map: visibility 0, no lookups, no updates.
- Shading: `shaders/shadow.ts` `sun_visibility` (8-tap PCF of bilinear compares, normal offset, small bias), called once per fragment in `lighting.ts` `static_light` (terrain, models, translucent, hull frame); `sun_vis_last` shadows the terrain's GGX sun highlight and the models' sun highlight too (one-line edits in `terrain.ts` and `models/shading.ts`). Ships receive but do not cast.
- Volumetric shafts (`volumetric.ts`, `shaders/volumetric.ts`): half-resolution march (24 steps at "high", a third and 16 steps at "medium", off at "low") through the shadow map up to the scene depth, Henyey-Greenstein phase, added onto the resolved scene before the sky and the particles. Dust only in nearly enclosed worlds (fades in from Enclosure 37 to 50; first tuned for all worlds, which turned open space milky grey, so open and half-open worlds now keep their black space and skip the pass).
- Gallery: pose `shade` (`gallery/shadePose.ts`: a camera in rock's shadow looking at sunlit rock, scored by sunlit air along the view) and scenes `cave-sunbeam` (seed 7, Enclosure 47), `sun-shafts` (seed 11, Enclosure 45: a shaft through a rock arch into a cavern) and `dark-cave-fight` (the fight content in the shade of `cave-sunbeam`'s cavern). `--query shadows=off` renders the pre-VQ9 sun for before shots and costs; `--query shadowbench=full|chunk` times the map updates.
- Measured (high-end desktop GPU, Chrome 154, 1920x1080, "high", gallery `VQ9-after` vs `VQ9-after-off`): terrain pass +0.01-0.04 ms where the sun can get in (open-sky 0.13 -> 0.15, cave-sunbeam 0.26 -> 0.29, sun-shafts 0.25 -> 0.29), no change in sealed levels; volumetric 0.06 ms at "high", 0.04 at "medium"; map updates (`shadowbench`): a full redraw of the level 0.05-0.20 ms (at load and when the region grows), one crater's two chunks 0.01-0.03 ms. All 23 scenes within budget; new budget shares `shadow` 0.3 and `volumetric` 0.6 ms. Estimated on the reference mid GPU (about 1/10 of the compute): volumetric 0.4-0.6 ms, terrain lookups +0.1-0.4 ms, a crater's update 0.1-0.3 ms on the frame after it, a full redraw 0.5-2 ms once at load; a measurement on that class is open (as for every VQ package). GPU memory +32 MB (map) + a half-resolution `rgba16float` target.
- Tests: `web/src/renderer/sunShadow.test.ts` (light-space axes and winding, the level inside the map, depth toward the sun, a point under a slab shadowed and the slab's top not, texel rectangles, dirty merging, region snapping, uniform struct sizes, bindings 8-10 and the shadowed highlights in the shaders, the dust per world type, quality presets), `web/src/gallery/shadePose.test.ts`. Browser smoke requires the `sun shadow caster` and `sun shadow clear` pipelines (124 checks pass); the gallery validates the volumetric pipelines.
- Before/after: `target/visual-gallery/{VQ9-before,VQ9-after-off,VQ9-after,VQ9-after-medium,VQ9-after-low}/` (`index.html`). Best: `VQ9-after/sun-shafts.png`, `cave-sunbeam.png`, `dark-cave-fight.png`, `open-sky.png` (pillar shadows on the islands).
- Open: (1) the default world (Enclosure 50) is sealed, so it is now lit only by the headlight, the hemisphere ambient and the dynamic lights; close cave walls stay dominated by the headlight's flood (VQ6's `HEADLIGHT_SPOT`, unchanged), so a tighter headlight cone would make shots and explosions read even more (pending review). (2) Ships do not cast shadows (would need a per-frame pass of the ships into the map or a small second map). (3) Slider worlds between Enclosure 37 and 49 are where shafts appear; a match setup that never picks those never shows them. (4) Reference-GPU timing.

**VQ2 as built (WIN9):** see [architecture/renderer.md](architecture/renderer.md). Scene into `rgba16float` with MSAA 4x (resolve), bloom (6 mips at "high", 13-tap down with Karis average and a soft-knee threshold at scene radiance 1.0, tent up, added), exposure 1.4, colour grade hook (`Renderer.settings.post.grade`: ASC CDL plus saturation and a monochrome blend that can keep one hue; `GRADE_PRESETS` neutral, caves, mines, sky, lastColor), vignette 0.35, AgX with a look (power 1.3, saturation 1.25), sRGB encode in the composite shader, half-LSB dither, film grain off. Display-authored colours are linearised (frame uniforms in TS, instance colours and shader literals in WGSL); emissive instances reach 6x their colour (`emissiveGain`). `shaders.ts` is split into `shaders/frame.ts`, `lighting.ts`, `terrain.ts`, `objects.ts`, `post.ts`. `RenderQuality` in `renderer/quality.ts` (high: MSAA 4x, 6 bloom mips; medium: MSAA 4x, 4 mips; low: no MSAA, no bloom, still tonemapped), `?quality=` forces one, otherwise one automatic step down after 5 s of GPU-timed frames (median > 8 ms medium, > 14 ms low). Measured with the gallery (high-end desktop GPU, Chrome 154, 1920x1080, "high"): post 0.08 ms, MSAA 4x about +0.03 ms on the terrain pass (high vs low: terrain 0.10 vs 0.07-0.08 ms), whole frame 0.12-0.21 ms; at 3840x2160 post 0.22 ms and MSAA about +0.11 ms. The reference mid GPU (GTX 1660 class) has about 1/5 of that bandwidth and 1/10 of the compute, so post is estimated at 0.4-0.9 ms (budget 1.2) and MSAA at 0.15-0.3 ms (budget 0.8); a measurement on that class is still open. Deviations: medium keeps MSAA 4x (WebGPU supports only 1 and 4 samples); "low" is HDR without MSAA and bloom rather than the pre-VQ2 LDR path (one cheap composite pass, same shaders on every adapter). The browser smoke now requires the six pipelines terrain, instanced, translucent, bloom down, bloom up, composite (not exactly three).

**VQ7 as built (WIN6):** see [architecture/renderer.md](architecture/renderer.md#sky-fog-and-per-world-look-vq7). `web/src/renderer/atmosphere.ts` (share code decoded in TS, world-type weights from Enclosure, seeded sun, nebula palette, galactic band and planet, fog and grade per world, `stripRoomWalls`, sun projection for the shafts), `web/src/renderer/sky.ts` and `shaders/sky.ts` (environment cube 512² with a full mip chain and a 1024 x 512 planet texture, both baked once per world; the sky pass drawn under the resolved scene; screen-space light shafts at "high"), the fog in `shaders/frame.ts` samples the cube (haze toward the sun and the nebula) and adds a height fog; `GRADE_PRESETS` caves, mines and sky tuned and blended per world, the Palette slider desaturates. Decisions the plan left open: the level box is sealed (ls-worldgen), so in open levels (Enclosure < 50) the renderer hides the sealing walls (CPU, per chunk) and draws a faint boundary grid within about 9 u of the camera; the sky is drawn after the MSAA resolve as an "under" composite (single-sampled; drawing it as the first draw of the MSAA pass cost the same ALU plus 4x sample writes), with the scene alpha as the shaft mask; the planet surface is baked (per-pixel noise cost about 1/3 of the pass). Gallery: scenes `open-sun` (camera placed behind a rock so the sun peeks past its edge: `pickSunPose`), `open-planet` (Enclosure 0) and `cave-opening` (Enclosure 36); `--no-atmosphere` (`?atmosphere=off`) renders the pre-VQ7 look for before shots of new scenes. Measured with the gallery (high-end desktop GPU, Chrome 154, 1920x1080, "high", 300 frames): sky pass 0.04-0.05 ms, sky plus shafts 0.09 ms (`open-sun`); the cave and mine scenes have no sky pass; the bake is a one-off at match start. Estimated on the reference mid GPU (about 1/10 of the compute): 0.4-0.5 ms sky, 0.5-0.6 ms with shafts (budget 0.6). Open: pillars that run floor-to-ceiling end at the hidden walls (a soft fade at the boundary would need the terrain shader's alpha, VQ3b's file); a measurement on the reference GPU.

**VQ8 as built (WIN9):** `web/src/renderer/gpuTimer.ts` (timestamp pairs per render pass, summed per label, 60-frame window; `Renderer.gpuTimings()`), the F3 overlay line `gpu <total> ms (worst ..) · <quality> · <pass> <ms>`, `Renderer.detailedTiming` (terrain and objects as separate passes; on in the gallery and while the overlay shows, else one pass timed as `scene`), `Renderer.timeOverride` (fixed shader time). Gallery: `web/src/gallery/` (`?gallery=<scene>`: offline practice on a share code from a fixed seed and sliders, camera pose picked by CPU ray casts against the chunk meshes from the spawn point, synthetic ships, shots and effect cues through `game/scene.ts`) and `tools/browser-smoke/gallery.mjs` (static server, Chrome/Edge with `--enable-webgpu-developer-features`, 1920x1080 shots and `manifest.json` per label in `target/visual-gallery/<label>/`, `index.html` with the labels side by side, budget check from `PASS_BUDGETS_MS` in `scenes.ts`: terrain 2.4 = 2.0 + MSAA 0.4, objects 0.9 = 0.5 + 0.4, particles 1.0, lights 1.0, sky 0.6, post 1.2, frame 8; a pass fails above 125 %). Scenes: `cave-closeup`, `cave-tunnel`, `open-sky`, `mine-shaft`, `ship-lineup`, `fight`; add a scene to `SCENES` (and, if it needs content, to `sceneContent` in `gallery.ts`). Deviations: no material-border or paint-edge close-up yet (needs painted terrain; VQ3b adds it); `--power low` (integrated GPU) depends on Chrome exposing that adapter to WebGPU (on the dev machine with a high-end desktop GPU and an AMD iGPU it does not, so the "medium" budget was not measured there).

| # | Package | What | Owner files | Share of the budget (mid GPU, high) | Depends on |
| --- | --- | --- | --- | --- | --- |
| 1 | **VQ8 Visual QA harness** | GPU timing via optional `timestamp-query` (per pass: terrain, objects, particles, post) shown in the debug overlay; `tools/browser-smoke/gallery.mjs` renders fixed scenes (cave tunnel close-up, open sky with islands, mine shaft, the 4-ship lineup, a scripted fight frame with an explosion at a fixed time) for fixed share codes into `target/visual-gallery/`, with a before/after HTML index; a budget check that fails the gallery run if any pass exceeds its share by more than 25 % | `web/src/renderer/gpuTimer.ts` (new), `web/src/ui/debugOverlay.ts`, `tools/browser-smoke/gallery.mjs` (new) | 0 (debug only) | — |
| 2 | **VQ2 HDR core and post** | Render to `rgba16float` with MSAA 4× (resolve), exposure, **AgX tonemap** and sRGB output (fixes washed or muddy mid-tones and clipped emissives), **bloom** (6-mip dual-filter down/up chain), vignette, film grain off by default, colour-grade hook (a LUT or curve per world type; later used by C1's Last Color Standing monochrome). Split `shaders.ts` into `shaders/frame.ts` (uniforms), `shaders/lighting.ts`, `shaders/terrain.ts`, `shaders/objects.ts` and `shaders/post.ts`, so later packages edit disjoint files | `web/src/renderer/renderer.ts`, new `web/src/renderer/post.ts`, `web/src/renderer/shaders/*` | post ≤ 1.2 ms; MSAA ≤ 0.8 ms | VQ8 (timing) |
| 3 | **VQ4 Ships and props** | A small procedural modelling kit in TS (extrude, lathe, bevel, mirror, smooth groups, emissive and livery masks per vertex) and **four distinct hulls** (Skitter: needle interceptor; Tinker: balanced wedge with side pods; Hauler: blocky armoured freighter; Tug: wide body with grapple arms), 600–2 000 triangles each, smooth or flat per part, team livery stripes, glowing engine nozzles (emissive, scale with `boosting`), canopy, blinking nav lights (red port, green starboard). Mesh per ship type (`MeshKind` `ship_skitter` and so on, selected by `ShipState.shipType`); decoys and ghosts use the owner's hull. Rework rocket, mine, crate, upgrade, gadget and wreck (wrecks break the actual hull into 3–4 parts). Hulls must stay inside their collision sphere (radius × 1.05, unit test) | `web/src/renderer/primitives.ts` → `web/src/renderer/models/*` (new), `web/src/game/scene.ts` (ship mesh choice only) | ships + props ≤ 0.5 ms (8 ships, 200 props) | — (works on current pipeline; looks better after VQ2) |
| 4 | **VQ3a Terrain mesh data** (Rust, client-only data) | (a) **Continuous normals**: per vertex, the gradient of the sample grid by central differences over neighbouring cells (the padded grid already has the neighbours), so normals agree across cells and chunks. (b) **Vertex AO**: 6–8 SDF probes along the normal and a cone (classic SDF AO: `1 − Σ_i w_i · max(0, k·i − sdf(p + n·k·i))`, k ≈ 0.5 u), packed into one u8 per vertex. (c) Optional single **Newton projection** of each vertex onto the zero set (`v −= sdf(v)·∇/|∇|²`), so the drawn rock matches the collision surface to about 0.05 u (§1.1 second-order error). Surface-nets golden mesh hash re-blessed; `sdf` golden unchanged (no `GENERATOR_VERSION` bump needed unless the fixture demands it). Meshing time per chunk +≤ 40 % (bench: `worldgen_bench`) | `crates/ls-worldgen/src/mesh.rs`, `crates/ls-worldgen/src/chunk.rs` (`mesh_surface_nets` only); the `ao` array export is an additive change in `crates/ls-wasm/src/lib.rs` (`ChunkMesh`) and `web/src/game/chunks.ts` | 0 GPU; CPU meshing ≤ 1.4× today | Must merge **before M3 B3** (B3 owns `ls-worldgen` and bumps the generator); ls-wasm line after A2 |
| 5 | **VQ3b Terrain shading** | Replace `grain`/`hash3(floor)` with **triplanar procedural rock**: 3-octave gradient-noise albedo variation, strata bands in world Y with per-world tilt, two detail-normal scales (tiling noise textures generated once at start-up by a compute shader into a 512² texture array, mipmapped, so no aliasing and no `sin`-hash artefacts); a per-material look (weak: sandy, crumbly, rough; rock: neutral; hard: dark blue-grey with **specular** mineral veins); **smooth material and paint blends**: replace `@interpolate(flat)` with per-vertex one-hot weights (vec4 unorm8), interpolated and sharpened with noise, so borders are organic curves, not triangles; paint keeps its colour-blind patterns. GGX specular (roughness per material), AO from VQ3a, hot/charged/glow states feeding bloom (emissive > 1) | `web/src/renderer/shaders/terrain.ts`, `web/src/renderer/mesh.ts` (attribute packing), new `web/src/renderer/rockTextures.ts` | terrain ≤ 2.0 ms (+1.0 over today) | VQ2 (split shaders), VQ3a for AO (falls back to AO = 1) |
| 6 | **VQ5 Particles and VFX** | **GPU particle system**: compute update, a pool of 32 k, camera-facing billboards and stretched velocity sprites, additive and alpha (sorted per emitter), **soft particles** against the depth buffer, procedural sprite atlas (spark, smoke puff, flame, ring, glow) baked at start-up. **Effect library** driven by existing events (`mechanics.ts` flashes, beams, shots, hits, deaths, pickups, scorch): muzzle flash per weapon family; projectile cores plus ribbon trails (replace stretched octahedra); impact sparks plus rock dust, with a debris burst on terrain hits; **explosions** (flash, fireball noise sphere, smoke, shockwave ring, embers, debris chunks, camera shake by distance); **engine exhaust** for every ship (flame plus heat glow, boost flare); hull damage smoke and sparks below 30 % hull; death explosion that throws the VQ4 wreck parts; shield hit ripple (impact point on the bubble); cloak refraction shimmer; pickup sparkle; ambient **dust motes** around the camera (motion parallax, speed sense, 1 500 motes, wrap-around volume). Effects are data-driven by visual id like `SHAPE_STYLES` (weapon data names an effect preset), so new weapons need no client code | new `web/src/renderer/particles.ts`, `web/src/renderer/shaders/particles.ts`, new `web/src/game/vfx.ts`, `web/src/game/scene.ts` (`addEffects` → vfx) | particles ≤ 1.0 ms (20 k live) | VQ2 (bloom, depth) |
| 7 | **VQ6 Dynamic lights** | Up to 128 point lights per frame (projectiles, explosions, muzzle flashes, engines, glowing pickups, hot rock hot-spots), **clustered forward** (16×9×24 froxel grid built in a compute pass), applied to terrain and objects with range falloff; light lifetimes from VQ5 effect presets; the headlight becomes a soft spot light. The biggest single step toward "nice to watch" in dark caves | `web/src/renderer/shaders/lighting.ts`, new `web/src/renderer/lights.ts` | lights ≤ 1.0 ms (64 lights) | VQ2; integrates with VQ5 (light emitters in effect presets) |
| 8 | **VQ7 Atmosphere and backdrop** | Starfield plus procedural nebula skybox for open-sky worlds (seeded by share code); fog colour tinted toward the sun and a subtle height gradient; per-world-type grade (caves warm, mines sodium-orange, sky cold blue) through VQ2's grade hook; light shafts through cave openings (screen-space radial blur from the sun, high only) | new `web/src/renderer/sky.ts`, `web/src/renderer/shaders/sky.ts`, grade presets in `post.ts` | ≤ 0.6 ms | VQ2 |

**VQ6 as built (WIN4):** see [architecture/renderer.md](architecture/renderer.md) "Dynamic lights". Clustered forward: a compute pass (`lights`) builds one 128-bit light mask per froxel of a 16x9x24 grid (screen tiles, exponential depth slices 0.5-240 u); terrain and objects look up their froxel from the clip position and loop over the set bits (`shaders/lighting.ts` `light()` and, for model materials, `light_spec()` with a Blinn-Phong highlight). Lights per frame: high 128, medium 32, low 16 (`RenderQuality.maxLights`), the best by intensity, range and distance to the camera after frustum culling. Sources (`web/src/game/lightFx.ts`): glowing projectiles by shape, engines (orange idle, blue-white boost, none while cloaked), muzzle pulses for new shots and impact or explosion pulses for vanished ones (white-hot fireballs cooling to orange and growing), ship deaths, the mechanics flashes (muzzle flashes, shockwaves, swaps, ...), Leech Arc beams, pickups, wreck embers, armed mines, mode objectives (reactor pulsing faster before detonation, core, extraction) and hot, charged or glowing rock (hot spots gathered from the chunk meshes per 6 u cell, breathing or crackling). The headlight is a soft spot along the view (full inside 14 degrees, 30 % beyond 40). Emitter API for VQ5 and C1: `LightFx.emit(preset or pulse, position, now, { color, scale })` with `LIGHT_PRESETS` (muzzle, spark, plasma, explosion, bigExplosion, shipDeath, pickup); an effect system that emits its own impacts sets `watchProjectiles = false`. VQ4 retune: engines 2.6 idle / 7.5 boost (were 0.9 / 2.6), nav lights 1.4 steady + 7.0 flash (0.45 + 3.0), lamps 4.5 (1.6). Gallery: new scenes `light-volley` (12 lights down a mine shaft) and `light-storm` (64 lights in the cave tunnel); `--lights off` renders the same frames unlit. Measured (high-end desktop GPU, Chrome 154, 1920x1080, high, 300 frames, on vs off): 64 lights cost about 0.07 ms (terrain +0.06, objects +0.01, compute 0.01), 12 lights 0.01-0.02 ms; scaled by the 10-12x compute gap to the reference mid GPU that is about 0.7-0.85 ms for 64 lights (budget 1.0; a measurement on that class is still open). Tests: `web/src/renderer/lights.test.ts` (falloff and range, selection and culling, packing and the view transform, froxel maths: every point in its own froxel, the light assignment conservative, the light info, quality caps, hot spots, shader bindings), `web/src/game/lightFx.test.ts` (pulse curves, emit and expiry, projectile appear and vanish, ship deaths, scene lights, objectives). Browser smoke: the `light clusters` compute pipeline is required and validates. Deviations and notes: "low" keeps 16 lights instead of the pre-VQ6 path (the lights are cheap and carry gameplay information); the sun has no occlusion, so caves that the sun direction reaches stay evenly lit and the lights read strongest in shaded and dark rock (online smoke shots `online-laser.png`, `online-rocket.png`); occluding the sun and ambient (VQ3b's AO, or a sky-visibility bake) is the next big step for the cave look. Light lifetimes do not come from VQ5's presets yet: until VQ5 calls `emit`, `LightFx.observe` derives impacts from vanished projectiles (a projectile that leaves the interest range also flashes). `tools/browser-smoke/models.mjs` reports `in-flight: never ready` on `main` too (pre-existing).

### D5 as built (M3 wave D, WIN6)

Visual polish against the review list after wave C. Gallery labels `D5-before` and `D5-after`
(`target/visual-gallery/index.html`; high-end desktop GPU, Chrome, 1080p, high): all 42 scenes within
budget, frames 0.15-0.61 ms.
- **Staircase borders between rock materials** (`cave-sunbeam`, `material-border`): the
  material id is a Voronoi field, but the client blurred one-hot ids over 2 mesh rings and kept
  them one-hot within 1.5 u of chunk faces, so borders followed the 1 u vertex grid and stepped
  at seams; the shader's two independent sharpens also left a grey rock seam or a mixed band
  between weak and hard rock. Now the mesher emits **display weights** per vertex
  (`Mesh.material_weights`, `MaterialRegion::blend_weights`: `0.5 + (d_other - d_m) / 6`,
  clamped, from the distances to the nearest site of each material; continuous in space,
  identical on shared seam vertices; ls-wasm `ChunkMesh.materialWeights()`), `terrainBlend.ts`
  uses them as they are (paint and states still blur), and `shaders/terrain.ts` resolves them
  by a steep soft-max of the weights displaced by mostly low-frequency rock noise
  (`MATERIAL_EDGE_SHARPNESS` 60): exactly one material wins almost everywhere, borders are
  crisp curves that meander with the rock. Mesher cost: one site scan per looked-up vertex as
  before (`per_material`; the cache radius now comes from the gap to the nearest other-material
  site), measured with The Squeeze's remesh benchmark on the same machine: p99 per chunk
  1.81-2.03 ms vs 1.77-1.95 ms on main (budget 3 ms; a first version with a second scan per
  border vertex was 2.0-2.5 ms). Not hashed (materials never were).
- **Folded triangles** (bore mouths and saddles): surface-nets quads are now split along the
  diagonal that folds less against the vertex normals (`mesh.rs` `split_quad`; the common case
  costs two cross and dot products). Folded triangles at the gallery bore's mouth 14 -> 9 of 560
  (`tests/thin_tunnels.rs` now asserts at most 1 in 50); over whole cavern levels the folded
  share drops by about 8 % (0.89 -> 0.82 % of triangles, seed 7). Most remaining folds are rock
  thinner than a cell (see open items). Mesh golden hashes (`surface_nets`, `dual_contouring`,
  `edited`) re-blessed; `sdf`, `GENERATOR_VERSION` and the replay hashes unchanged.
- **Sawtooth at hidden walls**: rock within `ROOM_CLIP` = 0.75 u of a hidden wall is cut at any
  distance (`room_fade`), so the triangles bridging rock and the stripped wall no longer show.
- **The Squeeze**: the shell casts no sun shadow (`SHELL_CASTER_MARGIN`, a fragment stage in the
  caster pass; `Renderer.setModeVolumes` passes the wall sphere to `SunShadow.setShell`), so
  the arena keeps its daylight (decision: "readability first" by default; pillars throw shadows onto
  the lit wall in `squeeze-close`). The mottled wall was the mode pass, not the rock: its spill
  light switched on at `s < 0`, and the meshed wall lies a little inside or outside the true
  sphere from cell to cell, which drew rings and blotches all over the wall; the spill now
  fades in over the band (`off_wall`). The wall reads as rock with a clean energy curtain.
- **Ship shadows**: a second sun map (1024², 2 MB, 40 u around the camera, texel-snapped) redrawn
  every frame from the ship and wreck instances; receivers multiply both maps (4-tap PCF,
  binding 11). Cost below the timer's 0.01 ms in every scene (`shadow 0.00`). New gallery pose
  `sunwall` and scene `ship-shadow` (three hulls before a sunlit cave wall);
  `?shipshadows=off` for comparisons.
- **Own cockpit frame in Last Color Standing**: `HullFrameState.keepColor` and the meter colour
  (`playerStyleFor`, main.ts), the frame shader writes the keep mask; new scene
  `last-color-cockpit`.
- Tests: ls-worldgen `material_weights_are_smooth_across_borders` (weights equal the field,
  every mesh edge changes them by at most 2/ramp per u), thin-tunnel fold bound; ls-wasm
  chunk meshes carry the weights; web `terrain.test.ts` (weights used without blur or pinning,
  soft-max and room clip in the shaders), `sunShadow.test.ts` (ship frame, texel snapping,
  both maps, shell casters), `hullFrame.test.ts`, `modeFx.test.ts`, `modeVisuals.test.ts`.
- **Open**: (1) rock blades thinner than a cell (cave lips, fin edges) keep a jagged outline
  where the 1 u grid samples them only here and there (`cave-sunbeam`, left edge; the mesh is
  watertight, the blade is just not sampled); a fix needs a thin-rock pass in the mesher
  (promote open corners where the exact field finds rock inside their half-cell box), like
  VQP's thin-air pass, with its own cost budget. (2) A few folded triangles at bore rims stay.
  (3) Ship shadows only within 40 u of the camera; reference-GPU timing open as for the other
  packages.

### VQP as built (WIN4)

Polish package after wave C round 1. Shared-file edits are small and listed at the end.

- **Thin bores** (VQ1 open item 1; `crates/ls-worldgen/src/mesh.rs`): surface nets only sees
  open space through positive corners, so a bore narrower than a cell between two corner rows
  vanished, and one touching a single row was drawn as a square of four vertices (the 1.2 u
  test bore about 0.65 u across). With the exact field (`surface_nets_with_sdf`, the game's
  mesher) `thin_air` finds thin open features as ridges of the corner values (open corners up
  to 0.75 that peak along two axes, strictly on one; rock corners that do, for bores between
  rows) and promotes rock corners within 0.5 of the surface next to them when Newton steps on
  the exact field find open space inside their half-cell box with rock again 1.6 u across
  (`open_within_box`; only true distance fields, slope 0.75 or more: carved bores, mine shafts;
  the bound cavern fields are meshed as before apart from carved spots). Vertices of cells
  touching marked corners go onto the exact surface (`fit_thin`: Newton steps, exact normal and
  occlusion; creases keep the grid snap, or a plain exact snap next to promoted corners) and
  then into the rock by the chord sag of the curvature they bend around (shape operator in the
  tangent plane, at most 0.35 u), so the faces, not the vertices, sit on the surface. Test
  `crates/ls-worldgen/tests/thin_tunnels.rs`: bores of radius 0.6, 0.75, 1.0 and 1.5 u through
  solid rock in 14 positions and directions each, 1 152 rays from the axis per bore. Before,
  the 0.6 u bore through cell centres was not drawn at all and diagonal ones were drawn in
  pieces (rays from the axis met rock 0.01 u away, or nothing); now every ray meets the wall,
  the mean drawn radius is within 0.08 u of the true one and the closest wall at 0.55 r or more
  (0.84 r for 1.5 u). A second test drills the gallery's bore into a 3.5 u rock ball: no vertex
  inside the bore (before: one 0.5 u off the surface, 0.1 u from the axis), every vertex within
  0.15 u of the surface, at most 1 in 25 triangles folded at the mouth (14 of 560; the grid
  cannot represent the rim). Cavern worlds (`tests/mesh_quality.rs`): vertex count +0.03 %,
  every statistic within 0.002 u of before; mine shafts unchanged. Meshing cost
  (`worldgen_bench`, development machine, 3 runs each): busy cavern chunk 1.83-1.97 ms before,
  2.08-2.23 ms after (the ridge scan); 200-crater remesh 11.7-19.4 ms before, 13.1-14.6 ms
  after. Golden mesh hashes (`surface_nets`, `edited`) re-blessed; `sdf` hashes and
  `GENERATOR_VERSION` unchanged (the mesh is client-only). Gallery `fit-tunnel`: the hole is
  drawn about 390 px wide at 2.5 u, as wide as 1.2 u is there (before: a 230 px square).
- **Cockpit canopy** (`renderer/hullFrameModels.ts`): pillars about 1.6x wider with a metal
  rail along the inner edge, a canopy bow across the top (every ship; the Hauler keeps its
  visor above it) and rounded corners, so the struts read as a window frame. Gallery
  `cockpit-sky` and `cockpit-hauler` (new), `cockpit-skitter`, `cockpit-tug`. Cost unchanged
  (objects pass 0.01-0.02 ms).
- **Fusion Charger charge-up** (`game/chargeFx.ts`; renderer.md "Charge-up"): core, orb,
  halo, pulsing ring, inflowing sparks, arcs, full-charge flare, red overcharge and a growing
  point light; other ships' charges from `ChargeStart` cues (ls-wasm now puts the charging
  weapon in the cue's `target`), the own one at the cockpit nose. Gallery `charge-up`,
  `charge-cockpit`: particles pass 0.02 ms.
- **Cloak refraction** (`renderer/cloak.ts`, `shaders/cloak.ts`; renderer.md "Cloak
  refraction"): closes VQ5's deviation "cloak refraction shimmer is not done". Gallery `cloak`
  (`?cloak=flat` for the old flickering translucent hull): objects pass 0.01 ms, frame 0.34 vs
  0.32 ms.
- **Own Leech Arc beam** (M3 carried-over item; `crates/ls-wasm/src/beam.rs`,
  `Game.localBeam()`, `EffectsState.frame(now, ctx, local)`): drawn from the predicted arcs on
  the frame the trigger fires; the server's own beam cues only correct the lock. Beams with a
  lock (remote ones too) now follow the target as it moves. Tests: ls-wasm
  `own_leech_arc_beam_is_drawn_locally_at_once` (online core against a room at zero latency:
  the beam is there on the firing frame, steady while held, gone within the fire interval after
  release, no own beam cue passed on), `beam::tests` (lock, kept lock, grounding),
  `web/src/game/beams.test.ts`.
- **Pillars at hidden walls** (VQ7 open item; renderer.md "Rock at the hidden walls"): rock
  fades into the sky over the last 3 u before a hidden wall when seen from 12-30 u away or
  more. Gallery `open-pillars` (camera 16 u below the hidden ceiling; `?roomfade=off` for the
  before shot).
- **Gallery**: new scenes `cockpit-hauler`, `cockpit-sky`, `open-pillars`, `charge-up`,
  `charge-cockpit`, `cloak`; `GalleryScene.pitch` and `belowCeiling` place a camera; content
  kinds `charge` and `cloak` (`web/src/gallery/vqpScenes.ts`). All 27 scenes within budget
  (label `VQP-after`; high-end desktop GPU, Chrome, 1080p, high: frames 0.15-0.57 ms).
- **Shared files touched**: `renderer.ts` (the `refract` pass list and `CloakPass`, the room
  box in the frame uniforms, `roomFade`), `shaders/frame.ts` (`room_min`, `room_max`,
  `room_fade`; `FRAME_UNIFORM_FLOATS` 60), `shaders/terrain.ts` (the coverage output),
  `post.ts` (`COPY_SRC` on the HDR scene texture), `main.ts` (charge tracker, charge lights,
  local beam, `refractCloak`), `game/scene.ts` (`refractCloak`), `game/vfx.ts` (`charges`),
  `game/mechanics.ts` (local beam, beams follow their lock), `game/session.ts` (`localBeam`),
  `gallery/*` (scenes), `crates/ls-wasm/src/{game.rs,lib.rs,shots.rs,mechanics.rs}`.
- **Open**: timings on the reference GPU; bore mouths keep a few folded triangles where the
  rim crosses a cell; carved holes narrower than about 0.55 u radius (Plasma Repeater pits)
  are still only what the grid samples; the own cockpit frame is not refracted while cloaked
  (the screen-edge shimmer stays).

### VQ3a as built (WIN11)

**Status: done; the AO byte reaches the client, its shading is VQ3b's.** `ls_worldgen::surface_nets` / `surface_nets_with_sdf` (`crates/ls-worldgen/src/mesh.rs`; the game meshes with the latter through `ChunkStore::mesh_surface_nets`):
- **Snap**: one Newton step from the mass point (at most 0.5 u) along the smooth gradient. The distance comes from a tricubic (Catmull-Rom) interpolation of the grid; where it and the trilinear one differ by 0.1 u or more (`SNAP_KINK`: a crease or a feature finer than a cell, about a quarter of the vertices in caverns) the exact field `ChunkStore::eval` is read instead (sparse `RegionSampler`). Deviation from the plan's "one exact evaluation per vertex": that alone cost +1 ms per busy chunk native and doubled meshing in wasm; the hybrid keeps almost all of the accuracy.
- **Normals**: trilinear interpolation of central-difference corner gradients (continuous across cells and chunks).
- **AO**: 3 probes along the normal (0.6, 1.4, 2.5 u; classic SDF occlusion scaled to a distance by the local gradient), `Mesh::ao` one byte per vertex, `ChunkMesh.ao()` in ls-wasm, `MeshData.ao` in the web client. Not drawn yet: VQ3b multiplies the ambient term by it (a local, uncommitted shader hookup was used for the preview screenshots). Plain cave tunnels come out around 160/255, flat or convex rock 255, creases and slots darker; the shader can shape the curve.
- `SampleGrid` corner values gained a 4-corner halo (`GRID_HALO`, 41³ per chunk) read from the neighbouring chunks' stored samples; `ChunkStore::sample_grid` generates the in-level neighbours (the first mesh of a fresh store generates 27 chunks at once: on a loading screen that is one long call, ~60-70 ms native for one chunk of a lazily replayed store, was 4 ms). Corners more than one cell outside the level are the sealing walls alone (rock either way). Vertices shared by two chunks keep bit-identical positions, normals and AO (`seam_free_across_chunks`), `DIRTY_MARGIN` stays 3.5 (`craters_near_chunk_borders_keep_undirtied_neighbours`).
- Same change, to pay for it: `sample_grid` copies corner rows per chunk and walks only the stored paint and state layers; `mesh_materials` reuses a material lookup while a vertex stays within a certified radius (`MaterialRegion::at_with_radius`, same result as `at`); `web/src/game/chunks.ts` starts another chunk in a frame only if the running average chunk time still fits the budget.

Measurements (release, the development machine; `cargo test -p ls-worldgen --release --test mesh_quality -- --nocapture`, plain surface nets in brackets):

| World (seed, enclosure, density) | Vertex error p50 / p95 | Centroid error p95 | Normal vs field p50 |
| --- | --- | --- | --- |
| 7, 50, 50 caverns | 0.004 / 0.091 u (0.012 / 0.198) | 0.143 u (0.237) | 1.7° |
| 42, 50, 50 caverns | 0.005 / 0.091 u (0.014 / 0.209) | 0.154 u (0.246) | 2.2° |
| 99, 70, 60 caverns/mines | 0.009 / 0.093 u (0.015 / 0.270) | 0.128 u (0.240) | 5.0° |
| 7, 20, 70 sky | 0.001 / 0.051 u (0.031 / 0.124) | 0.093 u (0.183) | 0.5° |
| 7, 100, 30 mine shafts | 0.015 / 0.080 u (0.000 / 0.354) | 0.061 u (0.174) | 4.5° |

Facets (`normals_are_smooth_and_follow_the_field`, bumpy test blob): the normals at the two ends of a mesh edge turn by at most 0.46° (p99) more than the field does between them, 4.42° with the per-cell normals; normal error 0.74° (1.12°).

Cost (meshing one chunk, all chunks generated; before → after):

| Measure | Before | After |
| --- | --- | --- |
| `worldgen_bench` busiest cavern chunk (14 586 tris), native | 0.98 ms | 1.65-2.17 ms (1.7-2.2x) |
| `worldgen_bench` mine chunk (9 506 tris), native | 0.71-0.80 ms | 1.38-1.54 ms (1.9x) |
| `worldgen_bench` remesh after 1 crater (2 chunks), native | 1.77-1.87 ms | 2.53-3.7 ms |
| `timing` test, bare grid (no exact field), native | 0.5 ms | 1.0 ms (asserts < 2 ms) |
| wasm (Node), cavern level 256 chunks, all chunks | 247 ms | 528-548 ms (2.2x) |
| wasm, per chunk p50 / p95 / max | 0.95 / 1.25 / 1.65 ms | 2.1 / 2.8 / 3.7 ms |
| wasm, smoke-test world 213 chunks | 100 ms | 154 ms (1.5x) |

The plan's "+40 % per chunk" is **not met** (about 2x). Every chunk still fits the 4 ms play budget on its own (wasm max 3.7 ms), and the loader no longer starts a second chunk that would overrun it. Largest remaining wasm costs: the per-vertex refine (~45 %), the exact field at creases (~30 %), and `libm::sqrtf`, which is a software routine on wasm32 and is 10 % of all meshing and generation time: `ls_math::det::sqrt` could call `f32::sqrt` (correctly rounded, identical bits; the mesher already does) for a free speed-up of the whole sim and generator in the browser.

Golden hashes: `surface_nets` and `edited` re-blessed for all six codes (native and wasm32 match, `node tools/determinism-check.mjs` passes); `sdf` and `dual_contouring` unchanged, no `GENERATOR_VERSION` bump. No replay hash changes.

Before/after screenshots (practice, fixed codes, same poses): `target/vq3a-shots/{before,after,after-ao}/{caves,default,mines}-{spawn,view1..4}.png`, side by side in `target/vq3a-shots/compare/`.

Total at "high" on the mid GPU: about 6.5–7.5 ms GPU, under the 8 ms target. "Medium" drops MSAA to 2×, bloom to 4 mips, particles to 10 k, lights to 32, and turns off light shafts.

### VQ3b as built (WIN2)

**Status: done.** The rock no longer shows the per-cube checkerboard, the `sin`-hash streaks or per-triangle material, paint and state switches. Before/after: `target/visual-gallery/{vq3b-before,vq3b-after}/` (`index.html` side by side; `vq3b-after-low` is the "low" preset).

- **Rock textures** (`web/src/renderer/rockTextures.ts`): at start-up a compute shader fills a 512² two-layer `rgba8unorm` texture array with tiling noise (periodic gradient noise, integer PCG hashes, no `sin`) and a second one builds the 10-level mip chain (2x2 box). Layer 0 "rock" (repeats every 9 u): height slope (rg), height (b: domain-warped fbm, ridged crests, Worley cracks on part of the cell edges), mineral vein ramp (a: warped zero lines of noise at an even width, in patches). Layer 1 "grain" (2.7 u): fine slope, grain height, speckle. Generated on the GPU in well under a frame; nothing on the CPU.
- **Terrain shader** (`shaders/terrain.ts`): triplanar (normal^4 weights; a projection nearly edge-on to the actual triangle, from `dpdx`/`dpdy`, is faded out, so the rounded normals over sharp mine-shaft creases do not smear) with the rock layer at 9 u (detail normal, cracks, cavity) and the grain layer at 2.7 u (fine normal), the rock layer's height at 31 u as the macro albedo blotch, and per-world **strata** (a 1D lookup of the rock height along a tilted axis: `TerrainParams` from `hashSeed(share code)`, tilt up to 28°, `RenderSettings.terrainSeed`). Detail normals use the surface-gradient method (no tangents). Per material: weak = sandy, crumbly, rough, stronger grain; rock = neutral with strata; hard = dark blue-grey, smoother, glossy **veins** (F0 0.55, roughness 0.18). **GGX** specular (Smith-Schlick, Schlick Fresnel) from the sun and the headlight; VQ6's dynamic lights reach the diffuse term through `light()` only. **AO**: VQ3a's byte (smoothstep 0.08-0.95, 85 %) times a cavity term from the rock height, on diffuse and specular.
- **Smooth blends** (`web/src/renderer/terrainBlend.ts`, client only): per vertex, one-hot weights (weak, hard, paint coverage, hot, charged, glow, scorch) are blurred over the mesh edges (2 passes, only within 2 edges of a triangle whose corners differ), packed with the AO into two `unorm8x4` per vertex (vertex slot 3, locations 3 and 4). The shader sharpens each weight around 0.5 with rock noise (`sharpen`), so borders are organic curves a few cm soft instead of grid staircases. Vertices within 1.5 u of a chunk face are shared with the neighbour chunk, which blurs with a different neighbourhood, so they keep their own weights (both chunks agree; the drawn weights stay continuous). Paint team and effect colour are dilated onto unpainted vertices next to paint; team and effect arrive as interpolated one-hot vectors and a power of 10 picks the dominant one, with a thin dark line where two paints meet (no mixed hue). Patterns (stripes, waves, dots) are anti-aliased and project along the smooth normal's dominant axis.
- **States**: hot = dark crust with glowing seams (cracks and an iso-line network of the relief, 4.5x orange-white in the seams), pulsing; charged = faint blue glow, small round sparks (integer hash, exact at level-scale coordinates) and flickering arcs; glow = soft green 0.9-1.4; scorch = charred and matte. All HDR (they bloom).
- **Quality**: `RenderQuality.terrainDetail` (pipeline override `DETAIL`): "low" samples only the rock layer (3 instead of 9 triplanar samples, no veins, no grain); the look is the same family, not the pre-VQ3b path (that path was the defect). Terrain pipelines are cached per MSAA count and detail; the terrain pipeline layout adds group 1 (texture array, anisotropic trilinear sampler, `TerrainParams`).
- **Gallery**: new scenes `material-border` (decor.ts `pickBorder`: the probe hit with the most materials within 2.5 u), `paint-edge` and `surface-states` (`decor.ts`: spheres of paint teams/colours or state bits on the chunk meshes where the camera looks, as the sim's edits mark vertices).
- **Measured** (gallery, high-end desktop GPU, Chrome 154, 1920x1080, "high", terrain pass before -> after): cave close-up 0.13 -> 0.22 ms, cave tunnel 0.10 -> 0.18, open sky 0.09 -> 0.29, mine shaft 0.10 -> 0.18, material border 0.04 -> 0.09, paint edge 0.13 -> 0.24, surface states 0.17 -> 0.23; "low" 0.07-0.22. With VQ2's factor (the reference mid GPU about 10x slower in compute) that is 1.8-2.9 ms against the 2.0 ms share (2.4 with MSAA; the gallery fails above 3.0): at the share, open sky slightly above. A run on the reference class is open; if it is over, the first savings are the macro sample (3 of 9 samples) and the second GGX lobe. Blend weights on the CPU (`node`, 15 500-triangle chunk): 0.14-0.2 ms without borders, about 0.6 ms with a border across it, 2.7 ms in the pathological case of every triangle mixed (unit test bound: 64x64 grid < 8 ms); real chunks add on top of the ~2 ms wasm meshing.
- **Squeeze walls** (open item from B2 x VQ3a): not reproduced. `shell_steps_keep_normals_and_occlusion_current` (ls-game) moves a wall in 0.5 u steps on three seeds and checks after every sixth step that the dirty-chunk remeshes equal a full remesh, normals and occlusion included; it passes. The marking margins (`SHELL_MESH_BAND` 2.5, blocks expanded by 2 u, `SHELL_TERRAIN_CLAMP` 8 vs the store's clamp 6) cover the normals' reach; the farthest occlusion probe (2.5 u) could in theory see a wall up to 0.5 u beyond the band, where its contribution is about zero. No margin was widened (that would cost Squeeze remeshes). Client-side, a dirty chunk still shades its old mesh until the loader gets to it (B2 measured up to 17 frames).
- **Deviations**: the plan's "one-hot weights as a vec4 unorm8 interpolated and sharpened" became blurred weights in two `unorm8x4` (a one-cell ramp leaves grid staircases); "low" keeps a cheap variant of the new look rather than the old path; strata are an albedo tint (no ledge normals).

### VQ4 as built (WIN10)

- **Kit** (`web/src/renderer/models/kit.ts`): `Model` with `loft` (rings of equal point count; a ring may collapse to a point), `lathe` (about X, Y or Z, elliptic sections), bevelled `box`, `sphere`, `add` with a point transform, `addMirrorX` (swaps port/starboard light parts), `smooth(creaseDeg)` / `flat()` smoothing groups, and `build()` (per-group normals, shared vertices). Solids are wound outward automatically (per-face reference points on the axis), so builders never care about vertex order. Material parts per triangle go into the mesh's per-vertex `team` byte; the instanced pipeline now binds that buffer (vertex slot 3, `@location(6)`), and `models/shading.ts` (`shade_model`, included by the instanced and translucent object shaders) turns the part into paint with panel seams and plate tones (hull, team-tinted gunmetal), livery (team colour), trim, metal, canopy glass (Fresnel reflection and highlight), engine glow (orange idle, blue-white boost, hot centre), nav lights (red port, green starboard, white tail double strobe; 1.2 s period, per-ship phase), lamps, glow (instance colour) and burnt paint (smooth soot noise with embers). All materials get Blinn-Phong specular from the sun and the headlight and a cool rim light. `PART_PLAIN` (255, the MeshBuilder default) is exactly the pre-VQ4 look, so every other mesh and the terrain are unchanged.
- **Hulls** (`models/ships.ts`), fitted so the farthest vertex is on the hitbox sphere (drawn at `radius / TINKER_RADIUS`): Skitter 1 208 triangles (needle fuselage, swept wings with missile rails, twin canted fins, one engine), Tinker 1 840 (wedge, bubble canopy, two engine pods on pylons with guns, dorsal fin, four engines), Hauler 1 948 (armoured block hull, raised cockpit, side armour plates with livery bars and rivets, cargo spine and belly container, floodlights, four engines), Tug 1 900 (wide flat body, nose winch, two grapple arms with three-pronged claws and pistons, outrigger engines). Each is 4 closed pieces. Instances carry `glow` (1 while boosting) and `blink` (nav phase) in the two former padding floats.
- **Mesh kinds** (`models/index.ts`): `ship_skitter`, `ship_tinker`, `ship_hauler`, `ship_tug`, `wreck_*` per type; `ship` and `wreck` stay as the Tinker's (fallback). `LEGACY_MESH_BUILDERS` keeps the pre-VQ4 primitives for every kind (`Renderer.create(canvas, { legacyModels: true })`; for RenderQuality.low once VQ8/VQ2 add it).
- **Wrecks** (`models/wrecks.ts`): the dead ship's hull pieces turned and drifted apart, engines, lights and glass dead, paint burnt. The sim's wreck entity carries no ship type (`[scrap, 0, 0, 0]`), so `web/src/game/wrecks.ts` (`WreckTypes`) matches a new wreck to a ship death seen within 3 u and 3 s; wrecks without one (joined late) take a stable type from their id. Cosmetic only. A sim change that replicates the type in the wreck's state bytes would make this exact (not done: ls-sim is out of scope for VQ packages).
- **Decoys and ghosts** take the owner's hull (`SceneExtras.shipTypeOf`, from the players list in `main.ts`; without it from the ships in view).
- **Props** (`models/props.ts`): rocket (lathe body, metal nose and fins, glowing motor, guidance band), harpoon (barbed head, cable eye), mine (smooth core, belt with indicator lights, six spikes), crate (bevelled panels, frame bars, light strips, latches), upgrade (cut gem in a metal ring), gadget (bevelled hex token, metal rim, glowing core). Bolt, orb, debris, scrap and duck are unchanged (VQ5 replaces projectile looks with particles).
- **Tests**: `web/src/renderer/models/models.test.ts` (triangle budget per hull, inside radius x 1.05 and filling it, distinct silhouettes (top or front view overlap < 80 % for every pair), parts and their placement, closed outward pieces, wrecks, props, legacy set, kit winding, mirror, smoothing, nav blink, instance packing), `web/src/game/wrecks.test.ts` (hull per type, boost glow, decoy/ghost owner hull, wreck matching).
- **Showcase and shots**: `?view=ships` (see `docs/dev-guide.md` 8.6) and `node tools/browser-smoke/models.mjs` write before/after pairs (`ship-bay`, `wrecks`, `props`, `in-flight`) and close-ups to `target/visual-gallery/vq4`, failing on console or WebGPU errors. VQ8's gallery can take the same URLs.
- **Cost**: `?view=ships&bench=1` (8 ships, 200 props, 8 wrecks per copy, 10 copies, 1920x1080, GPU time from `queue.onSubmittedWorkDone` minus an empty frame): about 0.01 ms per copy (126 000 triangles) after, 0.002-0.005 ms before (two runs: 0.0087 and 0.0105 ms after), on a high-end desktop GPU. The reference mid GPU was not available; even at 20x slower this stays well inside the 0.5 ms share.
- **Merge notes**: VQ2 splits `shaders.ts`; the VQ4 edits there are the `VsOut` fields `part`, `local_pos`, `local_normal`, `fx`, the vertex input `@location(6) part`, and `shade_model(...)` replacing the two `lit`/`mix` lines in the instanced and translucent fragment shaders (move them into `shaders/objects.ts`). `renderer.ts`: `PART_LAYOUT` in both object pipelines, `setVertexBuffer(3, mesh.teamBuffer)` in `InstanceBatch.draw`, the `legacyModels` option and the `glow`/`blink` instance floats. With HDR, raise `ENGINE_*`, `NAV_FLASH` and the lamp level in `models/shading.ts` toward 4-8.

### VQ5 as built (WIN3)

**GPU particle system** (`web/src/renderer/particles.ts`, `shaders/particles.ts`, `spriteAtlas.ts`; details in [architecture/renderer.md](architecture/renderer.md#particles-vq5)): a storage buffer of 96-byte particles in two oldest-first rings (up to 0.7 s of life, and longer-lived smoke, dust and debris in 30 % of the slots, so a flood of sparks never evicts smoke) plus up to 4 096 immediate sprites rebuilt every frame (projectile cores, engine flames, beams, glows); 32 768 slots at "high", 16 384 at "medium", 8 192 at "low". Camera-facing billboards, velocity-stretched sprites, fixed-length ribbon sections (dimmed end-on), surface-oriented quads (shield ripples); stretched sprites turn into billboards seen along their axis. Soft particles and occlusion against the scene depth (read in the pass, no depth attachment; multisampled or not). Procedural `rg8unorm` sprite atlas baked at start-up (glow, spark, four smoke puffs, flame with a heat channel, ring, star flare, shard, streak; 128² with mips). One premultiplied blend for additive light, alpha smoke and partly opaque flames; sprites at least 32 px wide ("high"; 20 / 12 px at medium / low) render into a half-resolution target that is composited onto the scene, the rest at full resolution. Ambient dust motes: 1 500 at "high" (800 medium, none low) in a 22 u cube wrapping around the camera, streaked by its speed.

**Effect library** (`web/src/game/vfxLibrary.ts`, pure functions over a sink and an RNG) and **wiring** (`web/src/game/vfx.ts`, `Vfx.update` once per frame from `main.ts`):
- muzzle flashes per family (`energy` flare and sparks, `kinetic` flash, flame tongue and a smoke wisp, `rocket` fire burst and smoke, `lob`), for every new projectile born next to its owner (projectiles have no ids on the wire: they are matched frame to frame by owner, visual and predicted position), small and below the view for the own ship; the Railspike's muzzle-flash cue is a big flare;
- projectile cores (energy shapes: a coloured halo and a white-hot centre stretched along the flight, replacing the octahedron and orb meshes, which `scene.ts` skips with `vfx: true`), ribbon trails (overlapping streak sections with birth times along the path), rocket motors and smoke trails with flickers of fire, sparkle trails (blob, arc, paint), armed-mine blink, the Tectonic Charge's pulse;
- impacts when a tracked projectile disappears: sparks with a flare and rock dust and shards on rock, plasma bursts, paint splats, harpoon thuds, explosions for rockets, missiles, grenades and mines (radius by shape times visual scale^1.5: Bolt Rocket 1.9 u, Heavy Rocket 4.6 u); a hit next to a shielded ship ripples the bubble (a ring in its tangent plane plus sparks) instead; none inside the own ship or beyond 220 u;
- explosions: flash and star flare, a fireball of turbulent flame puffs cooling from yellow-white to deep red, smoke born inside it after the fire, sparks and embers, a shockwave ring, rock dust and shards or hull shards with burning trails; camera shake by distance and size (`Vfx.shake`, added to the cue shake in `main.ts`); shockwave cues (Tectonic Charge, Hot Reactor) explode at their size with a level-wide ring for the Tectonic;
- ships: engine flames and glow glued to every nozzle (nozzle positions found once in the VQ4 hull meshes, `engineMountsOf`: Skitter 1, Tinker 4, Hauler 4, Tug 3), an exhaust plume that grows long and blue-white at boost, none while cloaked (a faint shimmer of glints instead); a death explosion when a ship's `alive` drops (hull shards, fire, smoke), a respawn ring; damage smoke and sparks below 30 % hull, heavy smoke with fire below 15 %; fresh wrecks smoulder for 6 s;
- cue effects: blinding flash burst, swap and rewind implosions, decoy return burst, overcharge sparks, the Tectonic fuse (pulsing red glow, embers), gadget switch rings; the Leech Arc beam is a crackling two-strand electric arc with glowing ends; the timed glows of `EffectsState` are soft sprites instead of translucent spheres;
- pickups glow and sparkle and burst when taken.
- `Vfx.lights(now)` lists short lights of explosions, muzzle flashes and impacts (position, colour, reach, fading strength) for VQ6.

Data-driven: `VFX_SHAPES` maps each visual shape to its core, trail, muzzle, impact and explosion radius; the weapon's visual colour and scale tint and size it, unknown shapes look like energy bolts.

**ls-wasm** (additive): NetEvent::Hit (online) and `Event::Damaged` (practice, through `ls_game::convert::events_to_net`) become client cues of kind `CUE_HIT` = 250 (attacker, victim, impact point, damage) in `takeCues()`; tests `practice_hits_on_ships_become_hit_cues`, `online_hits_become_hit_cues`. Other ships' hull is not replicated, so the damage smoke sums the hits a ship took since it spawned against its type's hull (`shipChoices`); repairs are not seen.

**Gallery**: particles are the sum of what happened before the frame, so scenes with content replay a short synthetic history through the same code with a seeded RNG (`web/src/gallery/vfxScenes.ts`). New scenes `explosion` (a Hauler blowing up 0.2 s ago, a burning Tinker) and `particles-stress` (an explosion every frame, 120 bolts with trails, four hulls at boost: 21 900 live particles). `gallery.mjs --vfx off` (`?vfx=off`) renders the pre-VQ5 mesh effects; the PASS line shows the live particle count. The browser smoke requires the `particles` and `dust motes` pipelines.

**Measured** (gallery, high-end desktop GPU, Chrome 154, 1920x1080, "high", GPU timestamps): particles pass 0.13-0.19 ms at 21 800-21 900 live particles over several runs (`particles-stress`; whole frame 0.33-0.37 ms), 0.02-0.03 ms in the fight, explosion and lineup scenes (200-350 particles plus 1 500 motes), 0.00 ms in empty scenes. A smoke-only worst case (two explosions per frame, 15 000 mostly large smoke puffs) took 1.12 ms before the half-resolution split and 0.40 ms after. "medium" 0.11 ms (16 000), "low" 0.05 ms (8 200). The reference mid GPU has about 1/5 of the fill rate and bandwidth, so the stress scene is estimated at 0.8-1.0 ms (budget 1.0) and normal fights at 0.1-0.2 ms; a measurement on that class is open (as for VQ2 and VQ4). CPU: effect bookkeeping and packing run in the frame loop (a few thousand spawns per second in a busy fight).

**Deviations from the plan**:
- No compute update pass: particle motion is analytic (spawn state, drag, lifetime), which needs no per-frame GPU work and no read-back; spawns are written once.
- No per-emitter sorting: a single premultiplied blend (additive light writes alpha 0); flames are partly opaque, which keeps fireballs from summing to a flat white disc. Smoke-over-fire order follows spawn order.
- Cloak refraction shimmer is not done (it needs a copy of the scene colour; a later package with the scene copy, e.g. VQ7's shafts, can add it); a cloaked ship shows a faint shimmer of glints. Done in VQP (`renderer/cloak.ts`).
- The death explosion does not throw the VQ4 wreck parts themselves (the wreck is a replicated entity the VQ4 meshes draw); it throws hull-shard sprites and the fresh wreck smoulders.
- Explosion size per shape and visual scale, not the weapon's splash radius (the client does not know it; ls-sim is out of scope).
- "low" keeps particles (8 192 slots, 0.35 density, no motes); the pre-VQ5 mesh effects stay behind `?vfx=off` (`Renderer.create(canvas, { particles: false })`) instead of `RenderQuality.low`. The gallery shows the low preset without errors (`--quality low`).

**Shared files touched** (minimal, additive): `renderer.ts` (the `particles` field and option, depth texture `TEXTURE_BINDING` and stored, the particle encode between scene and post), `quality.ts` (`particles` per preset), `game/scene.ts` (`vfx` extra: skip bolt meshes, mesh trails, glow shells, flash spheres; fainter shield bubble), `main.ts` (create, update, reset and clear the `Vfx`; shake), `gallery/gallery.ts` (vfx flag, simulation, live count), `gallery/scenes.ts` (two scenes), `tools/browser-smoke/gallery.mjs` (`--vfx`, particle count), `tools/browser-smoke/smoke.mjs` (required pipelines), `renderer/post.test.ts` (preset test ignores the particle field), `crates/ls-wasm/src/{game.rs,mechanics.rs}` (hit cues).

**Tests**: `web/src/renderer/particles.test.ts` (packing, integer flags, the two rings, wrapping uploads, live counts, immediates cap, sprite atlas shapes and mips, WGSL entry points, presets), `web/src/game/vfx.test.ts` (shape table, scene without mesh effects, muzzle once per volley and not on the first frame, trails continuous, impact on disappearance, rocket explosion with delayed smoke and shake, range limits, shield ripple placement, death and respawn, damage smoke threshold and healing on respawn, engine mounts per hull and boost plume, cloaked ships without flames, beams, shockwaves, pickups, seeded determinism and density, effect lights), `web/src/gallery/vfxScenes.test.ts` (fight history counts, explosion scene, the stress scene keeps about 20 k alive without evicting smoke).

Before/after shots: `target/visual-gallery/vq5-before/` (base), `vq5-legacy/` (new scenes with `--vfx off`), `vq5-after/`.

### VQ1 as built (WIN5)

- **FOV** (`web/src/game/camera.ts`): `fovYFor(setting, aspect, kick)`; the setting is the horizontal FOV at 16:9 (default 100° = 67.7° vertical; the plan's "66.7°" was a typo). Narrower screens keep the horizontal FOV (4:3: 83.6° vertical); wider ones keep the 16:9 vertical FOV (21:9: 114.8° horizontal) and stop at 115° horizontal (or the setting, if it is wider: 32:9 at 100 → 115°, 21:9 at 120 → 120°). Boost kick +4° (smoothstep, 250 ms in and out; only while flying with boost left). Unit tests: `camera.test.ts` (4:3, 16:10, 16:9, 21:9, 32:9, clamp, kick, junk input).
- **Settings** (`web/src/ui/viewSettings.ts`): "View" fieldset on the start screen (FOV slider 80-120, cockpit frame, fit ring), `localStorage` key `ls.view`, every access in try/catch (a throwing or missing store falls back to the defaults). The start-screen edit is two lines (`viewSettingsHtml()`, `bindViewSettings(form)`); B6 is merged and did not touch it.
- **Hull frame** (`web/src/renderer/hullFrame.ts`, `hullFrameModels.ts`): per ship type the nose deck (the VQ4 front loft), its side parts (Tinker pods with guns and nav lights, Hauler deck with bumper bars, floodlights, livery stripes and side armour plates, Tug winch, floodlights and grapple arms, Skitter chin guns) at the VQ4 hull's dimensions and fit, seen from an eye 0.17-0.26 u above the centre line (so the nose tip stays 15° or more below the crosshair), plus canopy pillars through fixed screen positions (bottom edge at a fifth of the width to the top corners; dark faces, metal chamfers) and a top visor (Hauler) or canopy bow (Tug). 1.2-2.4 k triangles. View space, own projection, depth squeezed into [0, 0.001] of the shared buffer, lit by `shade_model` with a cockpit shade. Tests (`hullFrame.test.ts`): nothing in the middle of the view, nose 15° or more below, nose at the real hull length, livery present, uniform packing.
- **Fit ring** (`web/src/ui/fitRing.ts`, `web/src/game/scaleCues.ts`; ls-wasm `crates/ls-wasm/src/probe.rs` + `Game.raycast`, `Game.sweepSphere`, `Game.shipRadius`, practice-only `Game.practiceEdit` for the gallery): deviation from "one raycast per frame": a ship-sized **sphere sweep** (contact measured with `ls_sim::terrain::surface_estimate`, like the collision) plus one short ray. A plain ray through an opening would place the ring at the far wall (small, "fits"); the sweep places it where the hull would touch, so a ring bigger than the hole means "won't fit". The ring is the hull radius projected at the contact's depth; amber ("blocked") when the aim point lies more than 0.6 u beyond the contact (a gap too narrow, or a wall you would scrape), pale blue when the contact is the rock you aim at; fades in between 12 and 8 u and out when it outgrows the screen. Tests: `probe.rs` (bored ball: Tinker enters a 1.2 u bore and stops at its dead end, Hauler stops at the rim with the contact at the rim's depth, a 0.3x bound field gives the same contact, head-on wall, scrapes, bad input), `fitRing.test.ts`, `scaleCues.test.ts`.
- **Cost**: GPU: the frame draws in the `objects` pass, +0.005-0.01 ms (high-end desktop GPU, gallery `cockpit-*` and `fit-*` scenes; objects pass 0.000 → 0.005-0.010 ms). CPU: the probes run at 30 Hz (every second frame). wasm in Node, 400 random views per world from open points (`sweep + ray`, per probe): seed 7 caverns p50 0.015 / p90 0.026 / p99 0.046 ms, seed 42 caverns 0.025 / 0.089 / 0.132 ms (max 0.38), seed 99 blend 0.041 / 0.065 / 0.129 ms, sky 0.003 / 0.031 / 0.047 ms, mine shafts 0.028 / 0.044 / 0.059 ms: averaged over the 30 Hz schedule at most 0.045 ms per frame at p90. The gallery's fit scene is a worst case (0.17-0.2 ms per probe: its 120 carve edits are evaluated on every field read).
- **Shots**: gallery labels `vq1-before` (`--query view=legacy`: same build, 75° vertical, no cockpit or ring) and `vq1-after`, scenes `fit-tunnel` (Tinker, ring inside the hole at the dead end, 8.1 u), `fit-tunnel-hauler` (amber ring larger than the hole, 2.5 u), `cockpit-skitter`, `cockpit-tug`; the browser smoke writes `target/browser-smoke/fit-tunnel.png` and checks that the ring shows. `--query` is a new gallery option.
- **Open**: (1) the 1.2 u test tunnel renders about 0.65 u wide: surface nets on the 1 u grid draw thin tubes much narrower than their field, so in thin tunnels the ring (correctly) looks bigger than the hole you see; VQ3a/VQ3b should look at sub-cell features. (2) Carved holes stop a ship that fits the hole geometrically at the rim edge (the max-of-SDFs edit field is only a bound at the edge, with slope 1, so VQ0's estimate does not help there: the Hauler in a 1.2 u bore stops 0.4 u earlier than a true distance would say); the sweep reports what the simulation does. (3) The frame's hull is team-tinted like the VQ4 hulls; its look is pending a visual review.

### FI as built (WIN3)

See [architecture/renderer.md](architecture/renderer.md#start-screen-lobby-flythrough-and-ship-bay-fi).
`web/src/attract/` (flight path, cinematic camera and synthetic dogfight, backdrop, start-screen
glue, lobby cinematic, hull view, gallery pages), the start screen redesigned
(`ui/startScreen.ts` + `ui/startScreen.css`: CSS/SVG wordmark with a loose-screw mark and a
chrome sheen, condensed display type, a left-docked glass panel, ship cards with turning hulls,
options and controls folded, fade in and out, the corner links and the loading card restyled),
the in-game ship bay's cards get a model box (`ui/shipSelect.ts` `CardBackdrop`, small edit).
Shared-file edits: `main.ts` (start intro, lobby cinematic, `PanelBay`, about 25 lines),
`renderer.ts` (`create(..., { device })`, lazy instanced meshes and `prepareMeshes`), `gpu.ts`
(`contextOn`), `style.css` (two `@import`s), `gallery/gallery.ts` (pages hand-off),
`gallery/scenes.ts` (`page`, four scenes, `bay` budget), `wasm/api.ts`; Rust: ls-wasm
`Game.practicePreview` and `Game.generateNearest`, ls-game `GameTerrain::generate_nearest`
(client only; no hash changes). Before/after: `target/visual-gallery/{FI-before,FI-after}/`
(the pre-FI start screen and showcase in `target/startup/FI-before/start.png` and
`target/fi/before-models/`). Open: the lobby flythrough only runs while the mouse is free (a
locked pointer keeps the cockpit); `prefers-reduced-motion` stills the logo but not the flight;
the backdrop shows about 6 s after load (the lazy level is generated a chunk per frame).

### Acceptance (whole track)

- The five review findings each map to a before/after pair in the gallery:
  - fit (VQ0 + VQ1 `fit-tunnel.png`);
  - ships (4-ship lineup);
  - textures (cave close-up);
  - polygon switches (material border and paint edge close-ups);
  - effects (fight frame with explosion and trails).
- 60 fps at 1080p "high" on the reference mid GPU in the scripted fight scene (`worst frame` ≤ 20 ms over 60 s); "medium" holds 60 fps on Iris Xe at 1080p (or 900p dynamic resolution).
- Zero WebGPU validation errors in the browser smoke, on Chrome and Edge.
- No change to any replay or worldgen sdf golden hash from VQ1–VQ8 (VQ3a re-blesses the surface-nets mesh hash only).

## 4. Scheduling against M3

M3's wave A owns `ls-sim` (A1), `ls-net`/`ls-game`/`ls-wasm` (A2), `ls-server` (A3), `ls-directory` (A4) and `ls-bots` (A5). Wave B owns `ls-worldgen` (B3) and `web/src/ui` (B6, B7). Wave C1 owns `web/src/renderer` and `mechanics.ts`.

| When | Visual work | Why there |
| --- | --- | --- |
| Now, with M3 wave A | **VQ0** inside A1's re-bless window (or by the lead just before A1); **VQ8**, **VQ2**, **VQ1**, **VQ4**, **VQ3a** in their own work folders | No file overlap with A1–A5 apart from the additive ls-wasm exports (merged after A2) and `ls-worldgen` (free in wave A). VQ2 must land early because it splits `shaders.ts` for everyone after it |
| With M3 wave B | **VQ3b**, **VQ5**, **VQ6**, **VQ7** | Renderer-only; B6/B7 do not touch `web/src/renderer`. VQ1's settings slider in `startScreen.ts` merges before B6 starts, or B6 absorbs it |
| **M3 wave C1** (extended scope) | C1 builds its mode visuals **on the new pipeline**, not on the old primitives: Squeeze wall glow and grind = VQ5 sparks and VQ6 lights at the shell; reactor fuse ring and holder highlight = VQ5 presets plus bloom; Heist core, carrier and extraction markers = emissive VQ4-style props plus particles; **Last Color Standing monochrome = a VQ2 grade pass** (not a separate shader path); **4 team colours** applied to VQ4 liveries, paint, exhaust and particles. Also in C1: the **first-impression pass**: a live 3D flythrough of the next world behind the start screen and lobby (camera on a spline through the network, all effects on), and the ship bay showing the rotating VQ4 hull of each type | C1 already owns `web/src/renderer` in wave C; the lobby screens exist only after B6 |
| M3 wave D | Visual review of the full gallery; tune exposure and grades; document the renderer in `docs/architecture/renderer.md` | |

If capacity is short, the order of value is: VQ0 → VQ2 → VQ5 → VQ4 → VQ3b (with VQ3a) → VQ6 → VQ1 → VQ7. VQ8 runs first because it costs little and every later package needs its timing and gallery.

## 5. Notes for package authors

- The terrain vertex attribute layout (`team` u32: team, surface, material, paint colour) is documented in `contracts.md` "Chunk meshes". VQ3a and VQ3b add attributes (AO and material weights) on the client side of that contract. Update the doc in the same change.
- Keep emissive values in physical HDR units after VQ2 (for example bolt cores at 4–8, explosion flash peak 20, paint glow 0.3) and let exposure and bloom do the work. Do not clamp to 1 in shaders any more.
- Particles and lights are cosmetic and may use `Math.random`. Never feed anything back into the sim or prediction.
- Each package keeps the old path behind `RenderQuality.low` until the gallery shows parity, so a GPU without `timestamp-query` or with low limits still runs.
