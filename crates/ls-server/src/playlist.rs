//! Match rotation: the playlist (`--playlist <file>`) and the cursor that
//! picks the next entry for the current player count.
//!
//! A playlist file is RON:
//!
//! ```ron
//! Playlist(
//!     entries: [
//!         // A built-in rule set by id, a random world, 4 to 32 players.
//!         (rules: "team_brawl", min_players: 4),
//!         // A rule set file (relative to the playlist file) on a fixed world.
//!         (rules: "my_rules.ron", world: Code("LS0G-0000-0000-0000-1001-6RFX-250V")),
//!         // An LR rule set code on a random world with slider ranges.
//!         (rules: "LRAW-740M-8S00-01JD-4", world: RandomSliders(enclosure: (20, 60), density: (30, 70))),
//!         // A random asteroid belt (Belt Up's slider ranges unless given).
//!         (rules: "team_brawl", world: RandomSliders(archetype: Belt, gravity_chaos: (0, 20))),
//!     ],
//! )
//! ```
//!
//! `rules` is a built-in rule set id (the file name in `data/rulesets/`
//! without `.ron`), a rule set file or an `LR` code; `world` is `Random` (the
//! default: random sliders in [`SliderRanges::CLASSIC`]), `RandomSliders(..)`
//! with a range `(lo, hi)` for any of the seven sliders (`enclosure`,
//! `density`, `verticality`, `gravity_chaos`, `palette`, `absurdity`,
//! `instability`; the others keep the default ranges) and an optional
//! `archetype` (`Classic`, the default, or `Belt`, whose default ranges are
//! [`SliderRanges::BELT`]), or `Code("LS..")`; `min_players` (default 1) and
//! `max_players` (default 32) bound the player count the entry is played
//! with. The server-wide bans and balance list apply to every entry.
//!
//! [`Rotation::pick`] walks the entries in order and skips those whose player
//! range does not fit the current player count. If none fits it falls back
//! to the first `team_brawl` entry, else to the next entry in order (see
//! [`Rotation::pick`]).
//!
//! **Belt Up** entries (M4 §3.8) race on asteroid belts: `Random` (or a
//! classic `RandomSliders` without its own ranges) becomes a random belt
//! with [`SliderRanges::BELT`], a classic world (a fixed code, or random
//! sliders the entry gave) is played as a belt on the same seed and
//! sliders ([`belt_code`]; the lobby shows the rewritten code), and the
//! entry takes at most [`BELT_UP_MAX_PLAYERS`] players. All heats are one
//! match (no room transition between heats).

use std::path::{Path, PathBuf};

use ls_game::MatchConfig;
use ls_sim::ruleset::BUILTIN_RULESETS;
use ls_sim::ModeKind;
use ls_worldgen::{Archetype, ShareCode, Sliders};
use serde::Deserialize;

use crate::rules::ServerRules;
use crate::server::{random_seed, ServerError};

/// Built-in rule set ids of the default playlist in rotation order (plan
/// §3.1), each with the alternative file names it may land under, and its
/// minimum player count. Ids without an embedded rule set yet are left out,
/// so the default playlist grows as the mode rule sets land.
pub const DEFAULT_ROTATION: [(&[&str], u8); 8] = [
    (&["team_brawl"], 4),
    (&["the_squeeze", "squeeze"], 2),
    (&["paint_the_void"], 1),
    (&["hot_reactor"], 2),
    (&["heist"], 2),
    (&["last_color_standing"], 2),
    // M4: one architect against 1-7 runners (2-8 players, see
    // `default_max_players`).
    (&["the_architect"], 2),
    // M4: a race of 2-8 ships on a random asteroid belt (see
    // `default_max_players` and `PlaylistEntry::for_mode`).
    (&["belt_up"], 2),
];

/// Largest player count of a default rotation entry: The Architect is
/// played by 2-8 (`docs/architecture/modes-and-lobby.md` "The modes as built"), Belt Up by up to
/// [`BELT_UP_MAX_PLAYERS`], the others by up to [`MAX_ENTRY_PLAYERS`].
pub fn default_max_players(id: &str) -> u8 {
    match id {
        "the_architect" => 8,
        "belt_up" => BELT_UP_MAX_PLAYERS,
        _ => MAX_ENTRY_PLAYERS,
    }
}

/// Rule set id of the fallback entry when no entry fits the player count.
pub const FALLBACK_RULES: &str = "team_brawl";

/// Largest player range an entry can name.
pub const MAX_ENTRY_PLAYERS: u8 = 32;

/// Most players of a Belt Up entry (one per start slot).
pub const BELT_UP_MAX_PLAYERS: u8 = ls_sim::modes::belt_up::MAX_RACERS as u8;

/// Whether `rules` are Belt Up's (they race on asteroid belts).
pub fn is_belt_up(rules: &ServerRules) -> bool {
    rules.base.mode.kind() == ModeKind::BeltUp
}

/// `code` as an asteroid belt: the same seed and sliders with the `Belt`
/// archetype (Belt Up on a classic code; unchanged if it is a belt).
pub fn belt_code(code: ShareCode) -> ShareCode {
    if code.archetype == Archetype::Belt {
        code
    } else {
        ShareCode::with_archetype(code.seed, code.sliders, Archetype::Belt)
    }
}

/// Inclusive ranges for the seven world sliders of a random world, in
/// share-code order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SliderRanges {
    pub enclosure: (u8, u8),
    pub density: (u8, u8),
    pub verticality: (u8, u8),
    pub gravity_chaos: (u8, u8),
    pub palette: (u8, u8),
    pub absurdity: (u8, u8),
    pub instability: (u8, u8),
}

impl SliderRanges {
    /// Random classic worlds (`docs/architecture/moods-and-world.md` "Classic levels"): Enclosure and
    /// Density at their defaults, Verticality 20-80, Gravity Chaos 0-60,
    /// Palette 0-50 (monochrome only when an entry asks), Absurdity 10-60,
    /// Instability 10-60.
    pub const CLASSIC: SliderRanges = SliderRanges {
        enclosure: (50, 50),
        density: (40, 40),
        verticality: (20, 80),
        gravity_chaos: (0, 60),
        palette: (0, 50),
        absurdity: (10, 60),
        instability: (10, 60),
    };

    /// Random asteroid belts for Belt Up entries (`docs/architecture/moods-and-world.md` "Belt Up"): Enclosure
    /// 30-70, Density 40-80, Verticality 30-70, Gravity Chaos 0-50, Palette
    /// 0-50, Absurdity 10-60, Instability 10-40.
    pub const BELT: SliderRanges = SliderRanges {
        enclosure: (30, 70),
        density: (40, 80),
        verticality: (30, 70),
        gravity_chaos: (0, 50),
        palette: (0, 50),
        absurdity: (10, 60),
        instability: (10, 40),
    };

    /// The default ranges of an archetype.
    pub fn for_archetype(archetype: Archetype) -> SliderRanges {
        match archetype {
            Archetype::Classic => SliderRanges::CLASSIC,
            Archetype::Belt => SliderRanges::BELT,
        }
    }

    /// The ranges in share-code order.
    pub fn to_array(self) -> [(u8, u8); 7] {
        [
            self.enclosure,
            self.density,
            self.verticality,
            self.gravity_chaos,
            self.palette,
            self.absurdity,
            self.instability,
        ]
    }
}

/// The world of a playlist entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorldChoice {
    /// Always this world.
    Fixed(ShareCode),
    /// A new random world of `archetype` for every match, sliders drawn from
    /// the ranges (inclusive).
    Random {
        ranges: SliderRanges,
        archetype: Archetype,
    },
}

/// Salts of the slider draws of a random world, in share-code order (the
/// first two as before generator version 4).
const SLIDER_SALTS: [u64; 7] = [0x51ed, 0xde45, 0x7e27, 0x6c4a, 0x9a1e, 0xab5d, 0x1257];

impl WorldChoice {
    /// A random classic world ([`SliderRanges::CLASSIC`]).
    pub fn random() -> Self {
        WorldChoice::Random {
            ranges: SliderRanges::CLASSIC,
            archetype: Archetype::Classic,
        }
    }

    /// A random asteroid belt ([`SliderRanges::BELT`]; Belt Up entries).
    pub fn random_belt() -> Self {
        WorldChoice::Random {
            ranges: SliderRanges::BELT,
            archetype: Archetype::Belt,
        }
    }

    /// The share code of the next match on this entry.
    pub fn share_code(&self) -> ShareCode {
        match self {
            WorldChoice::Fixed(code) => *code,
            WorldChoice::Random { ranges, archetype } => {
                Self::draw(random_seed(), ranges, *archetype)
            }
        }
    }

    /// The random world for `seed`: every slider drawn from its range.
    pub fn draw(seed: u64, ranges: &SliderRanges, archetype: Archetype) -> ShareCode {
        let pick = |(lo, hi): (u8, u8), salt: u64| {
            let span = u64::from(hi.saturating_sub(lo)) + 1;
            lo + (ls_math::rng::mix64(seed ^ salt) % span) as u8
        };
        let r = ranges.to_array();
        let mut a = [0u8; 7];
        for (i, v) in a.iter_mut().enumerate() {
            *v = pick(r[i], SLIDER_SALTS[i]);
        }
        let sliders = Sliders::from_array(a).unwrap_or_default();
        ShareCode::with_archetype(seed, sliders, archetype)
    }
}

/// One entry of the rotation.
#[derive(Debug, Clone, PartialEq)]
pub struct PlaylistEntry {
    /// Where the rules came from (built-in id, file or code), for logs.
    pub source: String,
    /// The rule set plus the server-wide bans and balance list.
    pub rules: ServerRules,
    pub world: WorldChoice,
    pub min_players: u8,
    pub max_players: u8,
}

impl PlaylistEntry {
    /// Whether `players` is inside the entry's range.
    pub fn fits(&self, players: usize) -> bool {
        (usize::from(self.min_players)..=usize::from(self.max_players)).contains(&players)
    }

    /// The configuration of the next match on this entry: a world (fixed or
    /// a new random one) and the effective rules (the balance list is
    /// re-read here). Tables come from `template`.
    pub fn match_config(&self, template: &MatchConfig) -> Result<MatchConfig, ServerError> {
        let mut cfg = template.clone();
        cfg.code = self.world.share_code();
        cfg.rules = self.rules.effective(&cfg.weapons, &cfg.gadgets)?;
        if cfg.rules.mode.kind() == ModeKind::BeltUp {
            cfg.code = belt_code(cfg.code);
        }
        Ok(cfg)
    }

    /// Belt Up entries: a default random world becomes a random belt and
    /// the player range is capped at [`BELT_UP_MAX_PLAYERS`] (see the module
    /// docs); other entries are unchanged.
    fn for_mode(mut self) -> Self {
        if is_belt_up(&self.rules) {
            if self.world == WorldChoice::random() {
                self.world = WorldChoice::random_belt();
            }
            self.max_players = self.max_players.min(BELT_UP_MAX_PLAYERS);
            self.min_players = self.min_players.min(self.max_players);
        }
        self
    }
}

/// A validated playlist (at least one entry).
#[derive(Debug, Clone, PartialEq)]
pub struct Playlist {
    entries: Vec<PlaylistEntry>,
}

/// RON form of a playlist file.
#[derive(Debug, Deserialize)]
#[serde(rename = "Playlist", deny_unknown_fields)]
struct PlaylistFile {
    entries: Vec<EntryFile>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct EntryFile {
    rules: String,
    #[serde(default)]
    world: WorldFile,
    #[serde(default = "one")]
    min_players: u8,
    #[serde(default = "max_players")]
    max_players: u8,
}

fn one() -> u8 {
    1
}

fn max_players() -> u8 {
    MAX_ENTRY_PLAYERS
}

#[derive(Debug, Default, Deserialize)]
enum WorldFile {
    #[default]
    Random,
    RandomSliders {
        #[serde(default)]
        archetype: Archetype,
        #[serde(default, deserialize_with = "some_range")]
        enclosure: Option<(u8, u8)>,
        #[serde(default, deserialize_with = "some_range")]
        density: Option<(u8, u8)>,
        #[serde(default, deserialize_with = "some_range")]
        verticality: Option<(u8, u8)>,
        #[serde(default, deserialize_with = "some_range")]
        gravity_chaos: Option<(u8, u8)>,
        #[serde(default, deserialize_with = "some_range")]
        palette: Option<(u8, u8)>,
        #[serde(default, deserialize_with = "some_range")]
        absurdity: Option<(u8, u8)>,
        #[serde(default, deserialize_with = "some_range")]
        instability: Option<(u8, u8)>,
    },
    Code(String),
}

/// A slider range written as a plain `(lo, hi)` tuple (absent: `None`).
fn some_range<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<(u8, u8)>, D::Error> {
    <(u8, u8)>::deserialize(d).map(Some)
}

fn invalid(msg: impl Into<String>) -> ServerError {
    ServerError::Playlist(msg.into())
}

impl Playlist {
    /// A playlist from entries (at least one).
    pub fn new(entries: Vec<PlaylistEntry>) -> Result<Playlist, ServerError> {
        if entries.is_empty() {
            return Err(invalid("the playlist has no entries"));
        }
        let entries: Vec<PlaylistEntry> =
            entries.into_iter().map(PlaylistEntry::for_mode).collect();
        for e in &entries {
            if e.min_players == 0 || e.min_players > e.max_players {
                return Err(invalid(format!(
                    "{}: player range {}..={} is empty",
                    e.source, e.min_players, e.max_players
                )));
            }
            if let WorldChoice::Random { ranges, .. } = e.world {
                for (lo, hi) in ranges.to_array() {
                    if lo > hi || hi > ls_worldgen::sliders::SLIDER_MAX {
                        return Err(invalid(format!(
                            "{}: slider range ({lo}, {hi}) is invalid",
                            e.source
                        )));
                    }
                }
            }
        }
        Ok(Playlist { entries })
    }

    /// The one-entry playlist of `--ruleset` / `--code` (and of
    /// [`crate::ServerConfig::new`]): `rules` (or the template's rules
    /// unchanged) on `world`, any player count.
    pub fn single(source: &str, rules: ServerRules, world: WorldChoice) -> Playlist {
        Playlist {
            entries: vec![PlaylistEntry {
                source: source.to_string(),
                rules,
                world,
                min_players: 1,
                max_players: MAX_ENTRY_PLAYERS,
            }
            .for_mode()],
        }
    }

    /// The default rotation ([`DEFAULT_ROTATION`], built-in rule sets that
    /// exist) on random worlds, or on `world` if given; `bans` and
    /// `balance_list` apply to every entry. Belt Up races on random belts
    /// (or on `world` as a belt; see the module docs).
    pub fn default_rotation(
        world: Option<ShareCode>,
        bans: &[String],
        balance_list: Option<&Path>,
    ) -> Result<Playlist, ServerError> {
        let world = world.map_or_else(WorldChoice::random, WorldChoice::Fixed);
        let mut entries = Vec::new();
        for (ids, min) in DEFAULT_ROTATION {
            let Some(id) = ids
                .iter()
                .copied()
                .find(|id| builtin_rule_set(id).is_some())
            else {
                continue;
            };
            entries.push(
                PlaylistEntry {
                    source: id.to_string(),
                    rules: ServerRules::new(
                        Some(id),
                        bans.to_vec(),
                        balance_list.map(Path::to_path_buf),
                    )?,
                    world: world.clone(),
                    min_players: min,
                    max_players: default_max_players(id),
                }
                .for_mode(),
            );
        }
        Playlist::new(entries)
    }

    /// Loads a playlist file; relative rule set paths are relative to the
    /// file. Every entry's rules are validated now.
    pub fn load(
        path: &Path,
        bans: &[String],
        balance_list: Option<&Path>,
    ) -> Result<Playlist, ServerError> {
        let text = std::fs::read_to_string(path)
            .map_err(|e| invalid(format!("{}: {e}", path.display())))?;
        Playlist::parse(&text, path.parent(), bans, balance_list)
            .map_err(|e| invalid(format!("{}: {e}", path.display())))
    }

    /// Parses playlist RON (see the module docs).
    pub fn parse(
        text: &str,
        base_dir: Option<&Path>,
        bans: &[String],
        balance_list: Option<&Path>,
    ) -> Result<Playlist, ServerError> {
        let file: PlaylistFile = ron::from_str(text).map_err(|e| invalid(e.to_string()))?;
        let mut entries = Vec::new();
        for (i, e) in file.entries.into_iter().enumerate() {
            let arg = resolve_rules_arg(&e.rules, base_dir);
            let rules = ServerRules::new(
                Some(&arg),
                bans.to_vec(),
                balance_list.map(Path::to_path_buf),
            )
            .map_err(|err| invalid(format!("entry {}: {err}", i + 1)))?;
            let world = match e.world {
                WorldFile::Random => WorldChoice::random(),
                WorldFile::RandomSliders {
                    archetype,
                    enclosure,
                    density,
                    verticality,
                    gravity_chaos,
                    palette,
                    absurdity,
                    instability,
                } => {
                    let d = SliderRanges::for_archetype(archetype);
                    WorldChoice::Random {
                        ranges: SliderRanges {
                            enclosure: enclosure.unwrap_or(d.enclosure),
                            density: density.unwrap_or(d.density),
                            verticality: verticality.unwrap_or(d.verticality),
                            gravity_chaos: gravity_chaos.unwrap_or(d.gravity_chaos),
                            palette: palette.unwrap_or(d.palette),
                            absurdity: absurdity.unwrap_or(d.absurdity),
                            instability: instability.unwrap_or(d.instability),
                        },
                        archetype,
                    }
                }
                WorldFile::Code(code) => WorldChoice::Fixed(
                    ShareCode::decode(&code)
                        .map_err(|err| invalid(format!("entry {}: {err}", i + 1)))?,
                ),
            };
            entries.push(PlaylistEntry {
                source: e.rules,
                rules,
                world,
                min_players: e.min_players,
                max_players: e.max_players,
            });
        }
        Playlist::new(entries)
    }

    pub fn entries(&self) -> &[PlaylistEntry] {
        &self.entries
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Never true (a playlist has at least one entry).
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// A playlist `rules` value: a relative file path is taken relative to the
/// playlist's directory when that file exists; ids and codes stay.
fn resolve_rules_arg(arg: &str, base_dir: Option<&Path>) -> String {
    let p = Path::new(arg);
    if let Some(dir) = base_dir {
        if p.is_relative() {
            let joined: PathBuf = dir.join(p);
            if joined.is_file() {
                return joined.to_string_lossy().into_owned();
            }
        }
    }
    arg.to_string()
}

/// The embedded rule set RON of a built-in id (`paint_the_void`, ...).
pub fn builtin_rule_set(id: &str) -> Option<&'static str> {
    BUILTIN_RULESETS
        .iter()
        .find(|(path, _)| {
            Path::new(path)
                .file_stem()
                .is_some_and(|stem| stem.eq_ignore_ascii_case(id))
        })
        .map(|(_, text)| *text)
}

/// The rotation cursor over a playlist.
#[derive(Debug, Clone, PartialEq)]
pub struct Rotation {
    playlist: Playlist,
    /// Index of the entry to try first on the next pick.
    next: usize,
}

impl Rotation {
    pub fn new(playlist: Playlist) -> Self {
        Rotation { playlist, next: 0 }
    }

    pub fn playlist(&self) -> &Playlist {
        &self.playlist
    }

    pub fn entry(&self, index: usize) -> &PlaylistEntry {
        &self.playlist.entries[index]
    }

    /// Picks the next entry for `players` and advances the cursor past it.
    /// With `players == 0` (nobody connected yet) the next entry in order is
    /// taken. Otherwise entries whose range does not contain `players` are
    /// skipped; if none fits, the first [`FALLBACK_RULES`] entry is taken,
    /// else the next entry in order.
    pub fn pick(&mut self, players: usize) -> usize {
        let n = self.playlist.entries.len();
        let order = (0..n).map(|k| (self.next + k) % n);
        let index = if players == 0 {
            self.next % n
        } else if let Some(i) = order
            .clone()
            .find(|&i| self.playlist.entries[i].fits(players))
        {
            i
        } else {
            self.playlist
                .entries
                .iter()
                .position(|e| e.source.eq_ignore_ascii_case(FALLBACK_RULES))
                .unwrap_or(self.next % n)
        };
        self.next = (index + 1) % n;
        index
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ls_sim::RuleSet;

    fn entry(source: &str, min: u8, max: u8) -> PlaylistEntry {
        PlaylistEntry {
            source: source.into(),
            rules: ServerRules::default(),
            world: WorldChoice::random(),
            min_players: min,
            max_players: max,
        }
    }

    fn rotation(entries: Vec<PlaylistEntry>) -> Rotation {
        Rotation::new(Playlist::new(entries).unwrap())
    }

    #[test]
    fn entries_outside_their_player_range_are_skipped() {
        let mut r = rotation(vec![
            entry("team_brawl", 4, 32),
            entry("squeeze", 2, 32),
            entry("paint_the_void", 1, 8),
        ]);
        // 2 players: Team Brawl (needs 4) is skipped.
        assert_eq!(r.pick(2), 1);
        assert_eq!(r.pick(2), 2);
        assert_eq!(r.pick(2), 1, "wraps around, skipping Team Brawl again");
        // Enough players: back in order.
        assert_eq!(r.pick(6), 2);
        assert_eq!(r.pick(6), 0);
        // 10 players: Paint the Void (max 8) is skipped.
        assert_eq!(r.pick(10), 1);
        assert_eq!(r.pick(10), 0);
        // Nobody connected: plain order.
        assert_eq!(r.pick(0), 1);
    }

    #[test]
    fn nothing_fits_falls_back_to_team_brawl_then_to_the_order() {
        let mut r = rotation(vec![entry("squeeze", 2, 32), entry("team_brawl", 4, 32)]);
        assert_eq!(r.pick(1), 1, "Team Brawl is the fallback");
        assert_eq!(r.pick(1), 1);
        let mut r = rotation(vec![entry("squeeze", 2, 32), entry("heist", 2, 32)]);
        assert_eq!(r.pick(1), 0);
        assert_eq!(r.pick(1), 1, "no Team Brawl: plain order");
    }

    #[test]
    fn playlist_files_parse_every_form() {
        let ptv = RuleSet::paint_the_void();
        let code = ptv.to_code().unwrap();
        let dir = std::env::temp_dir().join(format!("ls-server-playlist-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut custom = ptv.clone();
        custom.name = "Custom".into();
        std::fs::write(dir.join("custom.ron"), custom.to_ron()).unwrap();
        let world = ShareCode::new(7, Sliders::new(40, 30)).encode().unwrap();
        let text = format!(
            r#"Playlist(entries: [
                (rules: "paint_the_void"),
                (rules: "custom.ron", world: Code("{world}"), min_players: 2, max_players: 8),
                (rules: "{code}", world: RandomSliders(enclosure: (10, 20), density: (30, 30))),
                (rules: "sandbox_all_weapons", world: Random),
                (rules: "paint_the_void", world: RandomSliders(archetype: Belt, palette: (90, 100))),
            ])"#
        );
        let path = dir.join("playlist.ron");
        std::fs::write(&path, &text).unwrap();
        let p = Playlist::load(&path, &["railspike".into()], None).unwrap();
        assert_eq!(p.len(), 5);
        let e = p.entries();
        assert_eq!(e[0].rules.base.name, "Paint the Void");
        assert_eq!(e[0].world, WorldChoice::random());
        assert_eq!((e[0].min_players, e[0].max_players), (1, MAX_ENTRY_PLAYERS));
        assert_eq!(e[1].rules.base.name, "Custom");
        assert_eq!((e[1].min_players, e[1].max_players), (2, 8));
        assert_eq!(
            e[1].world,
            WorldChoice::Fixed(ShareCode::decode(&world).unwrap())
        );
        assert_eq!(
            e[2].world,
            WorldChoice::Random {
                ranges: SliderRanges {
                    enclosure: (10, 20),
                    density: (30, 30),
                    ..SliderRanges::CLASSIC
                },
                archetype: Archetype::Classic,
            }
        );
        assert_eq!(e[3].rules.base, RuleSet::sandbox_all_weapons());
        assert_eq!(
            e[4].world,
            WorldChoice::Random {
                ranges: SliderRanges {
                    palette: (90, 100),
                    ..SliderRanges::BELT
                },
                archetype: Archetype::Belt,
            }
        );
        assert_eq!(e[4].world.share_code().archetype, Archetype::Belt);
        // Bans apply to every entry.
        let mc = e[2]
            .match_config(&MatchConfig::paint_the_void(ShareCode::new(
                1,
                Sliders::default(),
            )))
            .unwrap();
        assert!(mc.rules.availability("railspike").is_banned());
        let s = mc.code.sliders;
        assert!((10..=20).contains(&s.enclosure) && s.density == 30, "{s:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn belt_up_entries_race_on_belts_with_eight_players() {
        let text = r#"Playlist(entries: [
            (rules: "belt_up"),
            (rules: "belt_up", world: Code("CODE")),
            (rules: "belt_up", world: RandomSliders(density: (70, 80)), max_players: 12),
            (rules: "team_brawl"),
        ])"#;
        let classic = ShareCode::new(77, Sliders::new(30, 60));
        let text = text.replace("CODE", &classic.to_string());
        let p = Playlist::parse(&text, None, &[], None).unwrap();
        let e = p.entries();
        assert_eq!(e[0].world, WorldChoice::random_belt());
        assert_eq!((e[0].min_players, e[0].max_players), (1, 8));
        assert_eq!(e[2].max_players, 8);
        assert_eq!(e[3].world, WorldChoice::random());
        assert_eq!(e[3].max_players, MAX_ENTRY_PLAYERS);
        let template = MatchConfig::paint_the_void(ShareCode::new(1, Sliders::default()));
        // A classic code is played as a belt on the same seed and sliders.
        let mc = e[1].match_config(&template).unwrap();
        assert_eq!(mc.code.archetype, Archetype::Belt);
        assert_eq!(
            (mc.code.seed, mc.code.sliders),
            (classic.seed, classic.sliders)
        );
        assert_eq!(mc.rules.mode.kind(), ModeKind::BeltUp);
        // Random belts, also with classic slider ranges the entry gave.
        for entry in [&e[0], &e[2]] {
            let mc = entry.match_config(&template).unwrap();
            assert_eq!(mc.code.archetype, Archetype::Belt);
        }
        assert!((70..=80).contains(&e[2].match_config(&template).unwrap().code.sliders.density));
        // Other modes keep classic worlds; a single Belt Up entry (--ruleset,
        // private rooms) gets the cap too.
        assert_eq!(
            e[3].match_config(&template).unwrap().code.archetype,
            Archetype::Classic
        );
        let rules = ServerRules::new(Some("belt_up"), Vec::new(), None).unwrap();
        let single = Playlist::single("belt_up", rules, WorldChoice::Fixed(classic));
        assert_eq!(single.entries()[0].max_players, 8);
        let mc = single.entries()[0].match_config(&template).unwrap();
        assert_eq!(mc.code, belt_code(classic));
        assert_eq!(belt_code(mc.code), mc.code);
    }

    #[test]
    fn bad_playlists_are_rejected_with_the_entry() {
        let bad = [
            ("Playlist(entries: [])", "no entries"),
            (
                r#"Playlist(entries: [(rules: "no_such_rules")])"#,
                "entry 1",
            ),
            (
                r#"Playlist(entries: [(rules: "paint_the_void", min_players: 5, max_players: 4)])"#,
                "player range",
            ),
            (
                r#"Playlist(entries: [(rules: "paint_the_void", world: RandomSliders(enclosure: (60, 50)))])"#,
                "slider range",
            ),
            (
                r#"Playlist(entries: [(rules: "paint_the_void", world: Code("LS00"))])"#,
                "entry 1",
            ),
            (r#"Playlist(entries: [(rulez: "x")])"#, "rulez"),
        ];
        for (text, needle) in bad {
            let e = Playlist::parse(text, None, &[], None)
                .unwrap_err()
                .to_string();
            assert!(e.contains(needle), "{text}: {e}");
        }
    }

    #[test]
    fn default_rotation_holds_the_existing_builtin_mode_rule_sets_in_order() {
        let p = Playlist::default_rotation(None, &[], None).unwrap();
        let ids: Vec<&str> = p.entries().iter().map(|e| e.source.as_str()).collect();
        let expected: Vec<&str> = DEFAULT_ROTATION
            .iter()
            .filter_map(|(ids, _)| {
                ids.iter()
                    .copied()
                    .find(|id| builtin_rule_set(id).is_some())
            })
            .collect();
        assert_eq!(ids, expected);
        assert!(ids.contains(&"paint_the_void"));
        // The Architect and Belt Up close the rotation (2-8 players), Belt Up
        // on random belts; the other entries keep classic random worlds.
        assert_eq!(&ids[ids.len() - 2..], ["the_architect", "belt_up"]);
        let range = |e: &PlaylistEntry| (e.min_players, e.max_players);
        let e = p.entries();
        assert_eq!(range(&e[e.len() - 2]), (2, 8));
        assert_eq!(range(&e[e.len() - 1]), (2, BELT_UP_MAX_PLAYERS));
        assert_eq!(e[e.len() - 1].world, WorldChoice::random_belt());
        assert!(e[..e.len() - 1]
            .iter()
            .all(|e| e.world == WorldChoice::random()));
        let fixed = ShareCode::new(3, Sliders::default());
        let p = Playlist::default_rotation(Some(fixed), &[], None).unwrap();
        assert!(p
            .entries()
            .iter()
            .all(|e| e.world == WorldChoice::Fixed(fixed)));
    }

    #[test]
    fn random_worlds_differ_and_stay_in_range() {
        let w = WorldChoice::Random {
            ranges: SliderRanges {
                enclosure: (0, 100),
                density: (5, 6),
                ..SliderRanges::CLASSIC
            },
            archetype: Archetype::Classic,
        };
        let codes: Vec<ShareCode> = (0..8).map(|_| w.share_code()).collect();
        assert!(codes.windows(2).any(|p| p[0].seed != p[1].seed));
        assert!(codes.iter().all(|c| (5..=6).contains(&c.sliders.density)));
    }

    /// Every slider of a random world stays in its range, and the draws
    /// cover the ranges (the M4 defaults for classic worlds and belts).
    #[test]
    fn random_worlds_draw_all_seven_sliders_in_their_ranges() {
        for (choice, ranges, archetype) in [
            (
                WorldChoice::random(),
                SliderRanges::CLASSIC,
                Archetype::Classic,
            ),
            (
                WorldChoice::random_belt(),
                SliderRanges::BELT,
                Archetype::Belt,
            ),
        ] {
            let WorldChoice::Random { ranges: r, .. } = choice else {
                panic!("random")
            };
            assert_eq!(r, ranges);
            let mut lo = [u8::MAX; 7];
            let mut hi = [0u8; 7];
            for seed in 0..2000u64 {
                let code = WorldChoice::draw(seed, &ranges, archetype);
                assert_eq!(code.archetype, archetype);
                for (i, v) in code.sliders.to_array().into_iter().enumerate() {
                    let (a, b) = ranges.to_array()[i];
                    assert!((a..=b).contains(&v), "slider {i}: {v} not in {a}..={b}");
                    lo[i] = lo[i].min(v);
                    hi[i] = hi[i].max(v);
                }
            }
            for (i, (a, b)) in ranges.to_array().into_iter().enumerate() {
                assert_eq!((lo[i], hi[i]), (a, b), "slider {i} covers its range");
            }
        }
        assert_eq!(SliderRanges::CLASSIC.verticality, (20, 80));
        assert_eq!(SliderRanges::BELT.instability, (10, 40));
    }
}
