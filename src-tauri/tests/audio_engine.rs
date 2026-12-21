//! Native audio engine against the real Sonivox SoundFont that ships with
//! alphaTab (installed by `pnpm install`): SF3 conversion, rendering a song
//! through effect chains, mixing and transport.

use std::path::PathBuf;
use std::sync::Arc;

use smart_beat_lib::audio::chain::{Chain, EffectConfig, EffectSlot, MAX_TRACK_EFFECTS, NoAssets};
use smart_beat_lib::audio::dsp::Effect;
use smart_beat_lib::audio::dsp::compressor::CompressorParams;
use smart_beat_lib::audio::dsp::drive::DriveParams;
use smart_beat_lib::audio::dsp::eq::graphic_bands;
use smart_beat_lib::audio::dsp::gate::GateParams;
use smart_beat_lib::audio::engine::{BLOCK, BusMix, ClickSound, Engine};
use smart_beat_lib::audio::parse_sound_font;
use smart_beat_lib::audio::song::{Song, SongData};

const RATE: f32 = 48_000.0;

fn soundfont_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../node_modules/@coderline/alphatab/dist/soundfont")
        .join(name)
}

fn sonivox() -> Arc<rustysynth::SoundFont> {
    let bytes = std::fs::read(soundfont_path("sonivox.sf3")).expect("run `pnpm install` first");
    Arc::new(parse_sound_font(&bytes).expect("SF3 converts"))
}

/// Two bars at 120 BPM: a distorted guitar (channel 0) playing a power chord
/// on every beat, and drums (channel 9) with kick and snare.
fn song() -> Song {
    let q = 960;
    let mut events = vec![[0, 0xC0, 30, 0]]; // distortion guitar
    for beat in 0..8u32 {
        let t = beat * q;
        for key in [40, 47] {
            events.push([t, 0x90, key, 100]);
            events.push([t + q - 10, 0x80, key, 0]);
        }
        events.push([t, 0x99, if beat % 2 == 0 { 36 } else { 38 }, 110]);
        events.push([t + 100, 0x89, if beat % 2 == 0 { 36 } else { 38 }, 0]);
    }
    Song::from_data(&SongData {
        division: q,
        events,
        tempos: vec![(0, 120.0)],
        metronome: (0..8).map(|b| (b * q, b % 4 == 0)).collect(),
        tracks: vec![vec![0], vec![9]],
        end_tick: 8 * q,
    })
    .unwrap()
}

fn render(engine: &mut Engine, seconds: f32) -> (Vec<f32>, Vec<f32>) {
    let frames = (seconds * RATE) as usize;
    let (mut l, mut r) = (vec![0.0; frames], vec![0.0; frames]);
    engine.render(&mut l, &mut r);
    (l, r)
}

fn rms(s: &[f32]) -> f32 {
    (s.iter().map(|x| x * x).sum::<f32>() / s.len().max(1) as f32).sqrt()
}

fn heavy_chain() -> Vec<EffectSlot> {
    let slot = |effect| EffectSlot {
        enabled: true,
        effect,
    };
    vec![
        slot(EffectConfig::Gate(GateParams::default())),
        slot(EffectConfig::Compressor(CompressorParams::default())),
        slot(EffectConfig::Drive(DriveParams::default())),
        slot(EffectConfig::Eq {
            bands: graphic_bands(),
        }),
    ]
}

#[test]
fn sf3_and_sf2_versions_have_the_same_presets() {
    let sf3 = sonivox();
    let sf2_bytes = std::fs::read(soundfont_path("sonivox.sf2")).unwrap();
    let sf2 = parse_sound_font(&sf2_bytes).unwrap();
    assert_eq!(sf3.get_presets().len(), sf2.get_presets().len());
    assert!(sf3.get_presets().len() > 100);
}

#[test]
fn plays_a_song_through_effect_chains() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    assert!((engine.duration() - 4.0).abs() < 1e-9);
    let chain = Chain::build(
        &heavy_chain(),
        MAX_TRACK_EFFECTS,
        RATE,
        BLOCK,
        &NoAssets,
        &smart_beat_lib::audio::plugin::PluginPool::default(),
    );
    assert!(chain.problems.is_empty());
    engine.set_track_chain(0, chain);
    engine.play();
    let (l, r) = render(&mut engine, 2.0);
    assert!(l.iter().chain(&r).all(|s| s.is_finite() && s.abs() <= 1.0));
    assert!(rms(&l) > 0.01, "silent: {}", rms(&l));
    assert!((engine.position() - 2.0).abs() < 0.01);
    let meters = engine.take_meters();
    assert!(meters.tracks.iter().all(|&p| p > 0.0), "{meters:?}");
}

#[test]
fn solo_and_mute_select_the_buses() {
    let level_with = |mixes: [BusMix; 2]| {
        let mut engine = Engine::new(sonivox(), RATE);
        engine.load(Arc::new(song())).unwrap();
        for (i, mix) in mixes.into_iter().enumerate() {
            engine.set_mix(i, mix);
        }
        engine.play();
        let (l, _) = render(&mut engine, 1.0);
        rms(&l)
    };
    let on = BusMix::default();
    let muted = BusMix { mute: true, ..on };
    let solo = BusMix { solo: true, ..on };
    assert_eq!(level_with([muted, muted]), 0.0);
    let both = level_with([on, on]);
    let guitar_solo = level_with([solo, on]);
    assert!(guitar_solo > 0.0 && guitar_solo < both);
}

#[test]
fn reports_every_loop_played_to_the_end() {
    // The Speed Trainer speeds up after loops; the engine reports them (#83).
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    engine.set_loop(Some((1.0, 1.5)));
    engine.seek(1.0);
    engine.play();
    render(&mut engine, 1.2);
    assert_eq!(engine.take_loops(), 2);
    assert_eq!(engine.take_loops(), 0, "reported once");
}

#[test]
fn counts_in_before_every_loop_in_time() {
    // Two clicks a quarter second apart, then the loop again: half a second between loops.
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    engine.set_loop(Some((1.0, 1.5)));
    engine.set_loop_count_in(Some((2, 0.25)));
    engine.seek(1.0);
    engine.play();
    render(&mut engine, 0.75);
    // The loop ended at 0.5 s: the count-in clicks, the song waits at the loop's start.
    assert_eq!(engine.take_loops(), 1);
    assert!(engine.is_active() && !engine.is_playing());
    assert!(
        (engine.position() - 1.0).abs() < 1e-9,
        "{}",
        engine.position()
    );
    render(&mut engine, 0.45);
    // 0.5 s of count-in, then 0.2 s of the loop.
    assert!(engine.is_playing());
    assert!(
        (engine.position() - 1.2).abs() < 0.01,
        "{}",
        engine.position()
    );
    // With the count-in off again, the next loop follows straight away.
    engine.set_loop_count_in(None);
    render(&mut engine, 1.0);
    assert!(engine.is_playing(), "no count-in once it is off");
}

#[test]
fn seeking_loops_and_stops_at_the_end() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    engine.set_loop(Some((1.0, 1.5)));
    engine.seek(1.0);
    engine.play();
    render(&mut engine, 2.0);
    assert!(
        engine.position() >= 1.0 && engine.position() < 1.5,
        "{}",
        engine.position()
    );
    engine.set_loop(None);
    engine.set_rate(2.0);
    engine.seek(3.5);
    render(&mut engine, 2.0);
    assert!(!engine.is_playing());
}

#[test]
fn renders_much_faster_than_real_time() {
    // A rough guard for the ADR's numbers: 8 tracks with the full chain must
    // render 4 s of audio in well under 4 s even in a debug build.
    let mut song = song();
    let mut tracks = Vec::new();
    for _ in 0..4 {
        tracks.push(vec![0]);
        tracks.push(vec![9]);
    }
    for (i, e) in song.events.iter_mut().enumerate() {
        e.track = (i % 8) as u16;
    }
    song.clicks.clear();
    song.track_channels = tracks;
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song)).unwrap();
    for t in 0..8 {
        engine.set_track_chain(
            t,
            Chain::build(
                &heavy_chain(),
                MAX_TRACK_EFFECTS,
                RATE,
                BLOCK,
                &NoAssets,
                &smart_beat_lib::audio::plugin::PluginPool::default(),
            ),
        );
    }
    engine.play();
    let started = std::time::Instant::now();
    render(&mut engine, 4.0);
    let factor = started.elapsed().as_secs_f32() / 4.0;
    assert!(factor < 1.0, "real-time factor {factor}");
}

#[test]
fn renders_the_whole_song_offline() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    let bytes = smart_beat_lib::audio::render_offline(
        &mut engine,
        48_000 * 60,
        &smart_beat_lib::audio::plugin::PluginPool::default(),
    )
    .unwrap();
    let frames = bytes.len() / 8;
    // 4 s of music plus the release tail.
    assert!(
        frames as f32 >= 4.0 * RATE && (frames as f32) < 6.0 * RATE,
        "{frames}"
    );
    let samples: Vec<f32> = bytes
        .chunks(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect();
    assert!(samples.iter().all(|s| s.is_finite()));
    assert!(rms(&samples) > 0.01);
}

#[test]
fn loop_points_come_from_ticks() {
    let song = song();
    assert!((song.seconds_at(960 * 2) - 1.0).abs() < 1e-9);
}

/// Every bundled preset (`src/lib/audio/presets.json`) loads, builds without
/// problems and turns a loud signal into finite, bounded, non-silent audio.
#[test]
fn every_bundled_preset_builds_and_sounds() {
    use smart_beat_lib::audio::chain::MAX_MASTER_EFFECTS;
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/lib/audio/presets.json");
    let data: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let presets = data["presets"].as_array().unwrap();
    assert!(presets.len() >= 10);
    let dir = tempfile::tempdir().unwrap();
    let library = Arc::new(smart_beat_lib::audio::library::Library::new(
        dir.path().to_path_buf(),
    ));
    for preset in presets {
        let id = preset["id"].as_str().unwrap();
        let slots: Vec<EffectSlot> =
            serde_json::from_value(preset["chain"].clone()).unwrap_or_else(|e| panic!("{id}: {e}"));
        let limit = if preset["target"] == "master" {
            MAX_MASTER_EFFECTS
        } else {
            MAX_TRACK_EFFECTS
        };
        assert!(slots.len() <= limit, "{id}: too many effects");
        let mut chain = Chain::build(
            &slots,
            limit,
            RATE,
            BLOCK,
            &library.assets(48_000),
            &smart_beat_lib::audio::plugin::PluginPool::default(),
        );
        assert!(chain.problems.is_empty(), "{id}: {:?}", chain.problems);
        let mut out = Vec::new();
        for block in 0..1_500 {
            let mut l: Vec<f32> = (0..BLOCK)
                .map(|i| 0.8 * (((block * BLOCK + i) as f32) * 0.05).sin())
                .collect();
            let mut r = l.clone();
            chain.process(&mut l, &mut r);
            out.extend(l);
        }
        assert!(
            out.iter().all(|s| s.is_finite() && s.abs() < 16.0),
            "{id}: unbounded"
        );
        assert!(rms(&out[out.len() / 2..]) > 0.001, "{id}: silent");
        // Mastering presets end in a limiter (#42): nothing gets past its ceiling.
        if let Some(ceiling) = slots.last().and_then(|s| match &s.effect {
            EffectConfig::Limiter(p) => Some(p.ceiling_db),
            _ => None,
        }) {
            let ceiling = 10f32.powf(ceiling / 20.0);
            let peak = out.iter().fold(0.0f32, |a, s| a.max(s.abs()));
            assert!(peak <= ceiling + 1e-5, "{id}: peak {peak} over {ceiling}");
        }
    }
}

#[test]
fn previews_a_drum_without_playing_the_song() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.preview(9, 38, 110).unwrap();
    let (l, _) = render(&mut engine, 0.3);
    assert!(rms(&l) > 0.001, "silent preview");
    assert!(!engine.is_playing());
}

#[test]
fn previews_a_string_with_its_instrument_and_stops_it() {
    // The low E of a guitar, with a nylon guitar (GM 25), as the tuner's reference note (#83).
    let mut engine = Engine::new(sonivox(), RATE);
    engine.preview_with(0, 24, 40, 100).unwrap();
    let (sounding, _) = render(&mut engine, 0.3);
    assert!(rms(&sounding) > 0.001, "silent reference note");
    assert!(!engine.is_playing());
    engine.preview_stop(0);
    // Released notes fade out: well after the release, nothing is left.
    let _ = render(&mut engine, 2.0);
    let (after, _) = render(&mut engine, 0.3);
    assert!(
        rms(&after) < rms(&sounding) / 10.0,
        "the note keeps ringing"
    );
}

fn playing_engine(setup: impl FnOnce(&mut Engine)) -> Engine {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    setup(&mut engine);
    engine.play();
    engine
}

fn chain_of(effects: Vec<EffectConfig>) -> Chain {
    let slots: Vec<EffectSlot> = effects
        .into_iter()
        .map(|effect| EffectSlot {
            enabled: true,
            effect,
        })
        .collect();
    Chain::build(
        &slots,
        MAX_TRACK_EFFECTS,
        RATE,
        BLOCK,
        &NoAssets,
        &smart_beat_lib::audio::plugin::PluginPool::default(),
    )
}

/// A chain that mostly changes the level (a clean boost with an output level).
fn gain_chain(db: f32) -> Chain {
    use smart_beat_lib::audio::dsp::drive::DriveMode;
    chain_of(vec![EffectConfig::Drive(DriveParams {
        mode: DriveMode::Boost,
        drive: 0.0,
        tone: 1.0,
        level_db: db,
        tight_hz: 20.0,
    })])
}

fn solo_guitar() -> [BusMix; 2] {
    [
        BusMix::default(),
        BusMix {
            mute: true,
            ..Default::default()
        },
    ]
}

#[test]
fn automation_switches_the_sound_at_a_bar() {
    let mut engine = playing_engine(|e| {
        for (i, mix) in solo_guitar().into_iter().enumerate() {
            e.set_mix(i, mix);
        }
        e.set_sound_chain(0, 0, gain_chain(0.0));
        e.set_sound_chain(0, 1, gain_chain(-18.0));
        // Bar 2 starts at 2 s.
        e.set_sound_switches(0, vec![(2.0, 1)]);
    });
    let (first, _) = render(&mut engine, 2.0);
    let (second, _) = render(&mut engine, 2.0);
    let ratio = rms(&second) / rms(&first);
    assert!(ratio < 0.3, "the quieter sound did not take over: {ratio}");
    // Seeking back plays the first sound again at once.
    engine.seek(0.5);
    let (again, _) = render(&mut engine, 1.0);
    assert!(rms(&again) > rms(&second) * 3.0);
    // Dropping the extra sound falls back to the first.
    assert_eq!(engine.set_sound_count(0, 1).len(), 1);
    engine.seek(2.5);
    let (back, _) = render(&mut engine, 1.0);
    assert!(rms(&back) > rms(&second) * 3.0);
}

#[test]
fn knob_turns_update_a_running_chain() {
    use smart_beat_lib::audio::dsp::delay::DelayParams;
    let delay = |time_ms| {
        vec![EffectSlot {
            enabled: true,
            effect: EffectConfig::Delay(DelayParams {
                time_ms,
                ..Default::default()
            }),
        }]
    };
    let mut engine = playing_engine(|e| {
        e.set_track_chain(
            0,
            Chain::build(
                &delay(300.0),
                MAX_TRACK_EFFECTS,
                RATE,
                BLOCK,
                &NoAssets,
                &smart_beat_lib::audio::plugin::PluginPool::default(),
            ),
        );
    });
    render(&mut engine, 0.2);
    assert!(engine.update_sound_chain(Some(0), 0, &delay(120.0), MAX_TRACK_EFFECTS));
    // Adding a block is not a knob turn.
    let mut longer = delay(120.0);
    longer.extend(delay(50.0));
    assert!(!engine.update_sound_chain(Some(0), 0, &longer, MAX_TRACK_EFFECTS));
    let (l, _) = render(&mut engine, 0.5);
    assert!(l.iter().all(|s| s.is_finite()));
}

#[test]
fn volume_and_mute_automation_follow_the_timeline() {
    use smart_beat_lib::audio::mixing::{Automation, AutomationData};
    let data = AutomationData {
        enabled: true,
        volume: vec![(0, 1.0), (1920, 1.0), (1921, 0.05)],
        pan: vec![],
        mute: vec![(0, 0.0), (3840, 1.0)],
    };
    let song = song();
    let mut engine = playing_engine(|e| {
        for (i, mix) in solo_guitar().into_iter().enumerate() {
            e.set_mix(i, mix);
        }
        e.set_automation(0, Automation::from_ticks(&data, |t| song.seconds_at(t)));
    });
    let (loud, _) = render(&mut engine, 1.0);
    render(&mut engine, 0.1);
    let (quiet, _) = render(&mut engine, 0.8);
    assert!(
        rms(&quiet) < rms(&loud) * 0.15,
        "{} vs {}",
        rms(&quiet),
        rms(&loud)
    );
    // Muted from 2 s (tick 3840) on: only the gain ramp's first block leaks.
    engine.seek(2.2);
    let (muted, _) = render(&mut engine, 0.5);
    assert_eq!(rms(&muted), 0.0);
}

#[test]
fn pan_eq_trim_and_master_pan() {
    use smart_beat_lib::audio::mixing::TrackEq;
    let level = |setup: &dyn Fn(&mut Engine)| {
        let mut engine = playing_engine(|e| {
            for (i, mix) in solo_guitar().into_iter().enumerate() {
                e.set_mix(i, mix);
            }
            setup(e);
        });
        let (l, r) = render(&mut engine, 1.0);
        (rms(&l), rms(&r))
    };
    let (centre_l, centre_r) = level(&|_| {});
    assert!((centre_l - centre_r).abs() < centre_l * 0.2);
    // Hard left: the right side is silent.
    let (_, right) = level(&|e| {
        e.set_mix(
            0,
            BusMix {
                pan: -1.0,
                ..Default::default()
            },
        )
    });
    assert!(right < 1e-4, "{right}");
    let (_, right) = level(&|e| e.set_master_pan(-1.0));
    assert!(right < 1e-4, "{right}");
    // Focus: trimming a track by -12 dB.
    let (trimmed, _) = level(&|e| {
        e.set_mix(
            0,
            BusMix {
                trim_db: -12.0,
                ..Default::default()
            },
        )
    });
    assert!(
        (trimmed / centre_l - 0.25).abs() < 0.05,
        "{}",
        trimmed / centre_l
    );
    // A deep cut on every band of the channel EQ.
    let (cut, _) = level(&|e| {
        e.set_track_eq(
            0,
            &TrackEq {
                graphic: vec![-15.0; 10],
                ..Default::default()
            },
        )
    });
    assert!(cut < centre_l * 0.3, "{cut} vs {centre_l}");
}

#[test]
fn drum_elements_have_their_own_mix_and_meters() {
    // Kick (36) and snare (38) on separate elements.
    let groups = vec![vec![35, 36], vec![38, 40]];
    let drums_only = [
        BusMix {
            mute: true,
            ..Default::default()
        },
        BusMix::default(),
    ];
    let run = |mixes: [BusMix; 3], stereo: bool| {
        let mut engine = playing_engine(|e| {
            for (i, mix) in drums_only.into_iter().enumerate() {
                e.set_mix(i, mix);
            }
            let split = e.synth_source().drum_split(&groups).unwrap();
            assert!(e.set_drum_split(1, Some(split)).is_none());
            e.set_drum_mix(1, &mixes, stereo);
        });
        let (l, r) = render(&mut engine, 2.0);
        (l, r, engine.take_meters())
    };
    let on = BusMix::default();
    let (both, _, meters) = run([on, on, on], true);
    assert_eq!(meters.drums[1].len(), 3, "kick, snare and other");
    assert!(meters.drums[1][0] > 0.0 && meters.drums[1][1] > 0.0);
    assert_eq!(meters.drums[1][2], 0.0, "nothing else was played");
    assert!(meters.drums[0].is_empty());
    let (no_snare, _, meters) = run([on, BusMix { mute: true, ..on }, on], true);
    assert_eq!(meters.drums[1][1], 0.0);
    assert!(rms(&no_snare) < rms(&both));
    let (kick_solo, _, meters) = run([BusMix { solo: true, ..on }, on, on], true);
    assert_eq!(meters.drums[1][1], 0.0);
    assert!(rms(&kick_solo) > 0.0);
    // Mono: both sides are the same even with a panned snare.
    let (l, r, _) = run([on, BusMix { pan: 1.0, ..on }, on], false);
    assert!(l.iter().zip(&r).all(|(a, b)| (a - b).abs() < 1e-6));
}

/// Audio lanes in the engine: one clip of a 330 Hz tone on a soloed lane, through the song's
/// sync map.
fn lane_engine(solo: bool, clip_ms: f64) -> Engine {
    let prepared = lane_prepared(solo, clip_ms);
    playing_engine(move |e| {
        drop(e.set_lanes(Some(prepared)));
    })
}

fn lane_prepared(solo: bool, clip_ms: f64) -> smart_beat_lib::audio::lanes::PreparedLanes {
    use smart_beat_lib::audio::backing::{BackingParams, DecodedAudio, SyncMap};
    use smart_beat_lib::audio::lanes::{LaneInputs, prepare};
    use smart_beat_lib::audio_lanes::{
        AudioClip, AudioLane, AudioLanes, AudioSource, AudioTake, ClipFade,
    };
    use std::collections::HashMap;
    let rate = 44_100u32;
    let tone: Vec<f32> = (0..rate as usize * 30)
        .map(|i| 0.5 * (std::f32::consts::TAU * 330.0 * i as f32 / rate as f32).sin())
        .collect();
    let audio = Arc::new(DecodedAudio {
        rate,
        channels: 1,
        left: tone.clone(),
        right: tone,
    });
    let id = "b".repeat(64);
    let lanes = AudioLanes {
        sources: vec![AudioSource {
            id: id.clone(),
            name: "t.wav".into(),
            ext: "wav".into(),
            path: None,
            embedded: true,
            legacy_entry: None,
        }],
        lanes: vec![AudioLane {
            id: "lane".into(),
            name: "Tone".into(),
            color: None,
            params: BackingParams {
                solo,
                ..Default::default()
            },
            follow_transposition: true,
            effects: vec![],
            auto_bypass: false,
            automation: vec![],
            sends: vec![],
            parent: None,
            folder: false,
            collapsed: false,
            group: 0,
            height: None,
            shown_in_score: false,
            clips: vec![AudioClip {
                id: "clip".into(),
                takes: vec![AudioTake {
                    name: "t".into(),
                    source_id: id.clone(),
                    offset_ms: 0.0,
                }],
                take: 0,
                start_ms: 0.0,
                length_ms: clip_ms,
                gain_db: 0.0,
                mute: false,
                locked: false,
                reversed: false,
                semitones: 0,
                cents: 0,
                playrate: 1.0,
                preserve_pitch: true,
                fade_in: ClipFade::default(),
                fade_out: ClipFade::default(),
                envelope: vec![],
                stretch: vec![],
                group_id: None,
            }],
        }],
        ..Default::default()
    };
    let sources = HashMap::from([(id, audio)]);
    let reversed = HashMap::new();
    let build = |_: Option<usize>, _: &[EffectSlot]| Chain::empty();
    let seconds_at = |t: f64| t;
    prepare(&LaneInputs {
        audio: &lanes,
        sources: &sources,
        reversed: &reversed,
        transpose: 0,
        sync: SyncMap::new(vec![(0.0, 0.5)]),
        output_rate: RATE,
        max_block: BLOCK,
        build_chain: &build,
        seconds_at: &seconds_at,
    })
}

/// An engine that only plays audio lanes: a song with a tempo map and a length but no tracks
/// and no notes (what the app loads while the notes are played by the SoundFonts player).
fn lanes_only_engine() -> Engine {
    use smart_beat_lib::audio::song::SongData;
    let data = SongData {
        division: 960,
        events: vec![],
        tempos: vec![(0, 120.0)],
        metronome: vec![],
        tracks: vec![],
        end_tick: 960 * 8,
    };
    let mut engine = Engine::new(sonivox(), RATE);
    engine
        .load(Arc::new(Song::from_data(&data).unwrap()))
        .unwrap();
    drop(engine.set_lanes(Some(lane_prepared(false, 5_000.0))));
    engine
}

#[test]
fn audio_lanes_play_alone_without_tab_tracks() {
    let mut engine = lanes_only_engine();
    engine.play();
    let (l, _) = render(&mut engine, 0.5);
    // The 330 Hz tone is there, with no notes of the song under it.
    let crossings = l[4_800..]
        .windows(2)
        .filter(|w| w[0] <= 0.0 && w[1] > 0.0)
        .count();
    let freq = crossings as f32 * RATE / (l.len() - 4_800) as f32;
    assert!((freq - 330.0).abs() < 8.0, "{freq} Hz");
    assert!(rms(&l[4_800..]) > 0.1);
    assert_eq!(engine.take_meters().tracks.len(), 0);
}

#[test]
fn a_start_at_a_frame_begins_on_that_frame_whatever_the_buffer_sizes() {
    for chunk in [64usize, 300, 480, 1_000, 2_048, 5_000] {
        let mut engine = lanes_only_engine();
        engine.play_at(10_000);
        let mut out = Vec::new();
        while out.len() < 12_000 {
            let (mut l, mut r) = (vec![0.0; chunk], vec![0.0; chunk]);
            engine.render(&mut l, &mut r);
            out.extend(l);
        }
        assert!(
            out[..10_000].iter().all(|x| *x == 0.0),
            "chunk {chunk}: silent before the start"
        );
        // The tone starts at its first sample on frame 10 000.
        assert!(
            out[10_000..10_000 + 200].iter().any(|x| x.abs() > 0.05),
            "chunk {chunk}: sound from the start frame"
        );
        assert_eq!(engine.clock_frames() as usize, out.len());
        assert!(engine.is_playing());
    }
}

#[test]
fn a_start_in_the_past_plays_at_once_and_pause_cancels_a_pending_start() {
    let mut engine = lanes_only_engine();
    render(&mut engine, 0.1);
    engine.play_at(100);
    let (l, _) = render(&mut engine, 0.05);
    assert!(engine.is_playing());
    assert!(rms(&l) > 0.05, "plays at once");

    let mut engine = lanes_only_engine();
    engine.play_at(50_000);
    engine.pause();
    let (l, _) = render(&mut engine, 2.0);
    assert!(!engine.is_playing());
    assert_eq!(rms(&l), 0.0, "a paused engine does not start later");
    // A play or a count-in replaces the pending start as well.
    engine.play_at(60_000);
    engine.play();
    assert!(engine.is_playing());
}

#[test]
fn audio_lanes_follow_sync_points_solo_and_play_past_the_song_end() {
    let mut engine = lane_engine(true, 5_000.0);
    let (l, _) = render(&mut engine, 1.0);
    // Solo on the lane silences the score, so only the 330 Hz tone is left.
    let crossings = l[4_800..]
        .windows(2)
        .filter(|w| w[0] <= 0.0 && w[1] > 0.0)
        .count();
    let freq = crossings as f32 * RATE / (l.len() - 4_800) as f32;
    assert!((freq - 330.0).abs() < 5.0, "{freq} Hz");
    let meters = engine.take_meters();
    assert_eq!(meters.lanes.len(), 1);
    assert!(meters.lanes[0].1 > 0.3);
    // Paused: the lanes stop too.
    engine.pause();
    let (paused, _) = render(&mut engine, 0.2);
    assert!(rms(&paused) < 1e-4);
    // Offline renders include the lanes, and keep going until the last clip ends, even when
    // that is after the end of the song.
    let song_end = lane_engine(false, 1_000.0).duration();
    let mut offline = lane_engine(false, (song_end + 6.0) * 1000.0);
    let bytes = smart_beat_lib::audio::render_offline(
        &mut offline,
        48_000 * 120,
        &smart_beat_lib::audio::plugin::PluginPool::default(),
    )
    .unwrap();
    let seconds = bytes.len() as f64 / 8.0 / 48_000.0;
    assert!(
        seconds > song_end + 5.0,
        "{seconds} s for a {song_end} s song"
    );
}

/// The mastering chain (#39): EQ, compressor and limiter keep the song under
/// the ceiling, and the meters show the compressor and limiter working.
#[test]
fn mastering_chain_limits_the_song_and_meters_the_reduction() {
    use smart_beat_lib::audio::dsp::limiter::LimiterParams;
    let mut engine = playing_engine(|engine| {
        engine.set_master_volume(1.0);
        engine.set_master_chain(chain_of(vec![
            EffectConfig::Eq {
                bands: graphic_bands(),
            },
            EffectConfig::Compressor(CompressorParams {
                threshold_db: -30.0,
                ratio: 4.0,
                makeup_db: 12.0,
                ..Default::default()
            }),
            EffectConfig::Limiter(LimiterParams {
                ceiling_db: -3.0,
                input_db: 12.0,
                ..Default::default()
            }),
        ]));
    });
    let (l, r) = render(&mut engine, 2.0);
    let ceiling = 10f32.powf(-3.0 / 20.0);
    let peak = l.iter().chain(&r).fold(0.0f32, |a, s| a.max(s.abs()));
    assert!(l.iter().chain(&r).all(|s| s.is_finite()));
    assert!(peak <= ceiling + 1e-4, "peak {peak}");
    assert!(rms(&l) > 0.05, "loud, not silent");
    let meters = engine.take_meters();
    assert_eq!(meters.reduction.master.len(), 3);
    assert!(
        meters.reduction.master[1] > 1.0,
        "compressor: {:?}",
        meters.reduction.master
    );
    assert!(
        meters.reduction.master[2] > 0.1,
        "limiter: {:?}",
        meters.reduction.master
    );
    assert_eq!(meters.reduction.tracks.len(), 2);
    // Read once: the next read starts from zero.
    assert!(
        engine
            .take_meters()
            .reduction
            .master
            .iter()
            .all(|&m| m == 0.0)
    );
}

/// Every compressor and limiter preset of the pedals (#39) builds and keeps the
/// audio finite and bounded.
#[test]
fn every_dynamics_preset_builds_and_sounds() {
    let path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/lib/audio/dynamics-presets.json");
    let data: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    for preset in data["presets"].as_array().unwrap() {
        let id = preset["id"].as_str().unwrap();
        let mut slot = preset["params"].clone();
        slot["type"] = preset["type"].clone();
        slot["enabled"] = true.into();
        let slot: EffectSlot = serde_json::from_value(slot).unwrap_or_else(|e| panic!("{id}: {e}"));
        let mut chain = Chain::build(
            &[slot],
            MAX_TRACK_EFFECTS,
            RATE,
            BLOCK,
            &NoAssets,
            &smart_beat_lib::audio::plugin::PluginPool::default(),
        );
        assert!(chain.problems.is_empty() && !chain.is_empty(), "{id}");
        let mut out = Vec::new();
        for block in 0..400 {
            let mut l: Vec<f32> = (0..BLOCK)
                .map(|i| 0.9 * (((block * BLOCK + i) as f32) * 0.03).sin())
                .collect();
            let mut r = l.clone();
            chain.process(&mut l, &mut r);
            out.extend(l);
        }
        assert!(
            out.iter().all(|s| s.is_finite() && s.abs() < 8.0),
            "{id}: unbounded"
        );
        assert!(rms(&out[out.len() / 2..]) > 0.01, "{id}: silent");
        if preset["type"] == "limiter" {
            let ceiling = 10f32.powf(preset["params"]["ceilingDb"].as_f64().unwrap() as f32 / 20.0);
            assert!(
                out.iter().all(|s| s.abs() <= ceiling + 1e-5),
                "{id}: over the ceiling"
            );
        }
    }
}

#[test]
fn count_in_clicks_then_starts_the_song_on_time() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    engine.set_metronome_volume(0.0);
    engine.start_count_in(2, 0.25);
    assert!(engine.is_active());
    assert!(!engine.is_playing());

    // The clicks are heard although the metronome is off, and the song waits.
    let (l, _) = render(&mut engine, 0.4);
    assert!(l.iter().any(|v| v.abs() > 0.01));
    assert_eq!(engine.position(), 0.0);

    // Two beats of 0.25 s: the song starts at 0.5 s (within one block).
    render(&mut engine, 0.2);
    assert!(engine.is_playing());
    let position = engine.position();
    assert!((0.09..0.11).contains(&position), "position {position}");
}

const SOUNDS: [ClickSound; 4] = [
    ClickSound::Classic,
    ClickSound::Woodblock,
    ClickSound::Cowbell,
    ClickSound::Bell,
];

fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |m, v| m.max(v.abs()))
}

fn click(sound: ClickSound, accent: bool) -> Vec<f32> {
    (0..2000)
        .map(|i| sound.sample(accent, i as f64 / 48_000.0))
        .collect()
}

#[test]
fn every_click_sound_is_audible_bounded_and_ends() {
    for sound in SOUNDS {
        for accent in [true, false] {
            let n = (sound.seconds() * 48_000.0) as usize;
            let samples: Vec<f32> = (0..n + 100)
                .map(|i| sound.sample(accent, i as f64 / 48_000.0))
                .collect();
            let p = peak(&samples);
            assert!(
                (0.05..=1.0).contains(&p),
                "{sound:?} accent {accent}: peak {p}"
            );
            assert!(
                samples[n..].iter().all(|v| v.abs() < 1e-3),
                "{sound:?} rings on"
            );
        }
        assert_ne!(
            click(sound, true),
            click(sound, false),
            "{sound:?}: no accent"
        );
    }
    for (i, a) in SOUNDS.iter().enumerate() {
        for b in &SOUNDS[i + 1..] {
            assert_ne!(
                click(*a, false),
                click(*b, false),
                "{a:?} and {b:?} sound the same"
            );
        }
    }
}

#[test]
fn the_metronome_can_be_louder_than_the_master_volume() {
    let click_peak = |volume: f32| {
        let mut engine = Engine::new(sonivox(), RATE);
        engine.load(Arc::new(song())).unwrap();
        engine.set_master_volume(1.0);
        engine.set_metronome_volume(volume);
        engine.set_click_sound(ClickSound::Woodblock);
        engine.play();
        peak(&render(&mut engine, 0.1).0)
    };
    let (normal, loud) = (click_peak(1.0), click_peak(3.0));
    assert!(loud > normal, "{loud} vs {normal}");
}

#[test]
fn the_count_in_waits_for_all_chosen_beats() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    engine.set_click_sound(ClickSound::Bell);
    engine.start_count_in(6, 0.1);
    render(&mut engine, 0.55);
    assert!(!engine.is_playing(), "six beats of 0.1 s are not over yet");
    render(&mut engine, 0.1);
    assert!(engine.is_playing());
}

#[test]
fn pausing_or_seeking_cancels_the_count_in() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    engine.start_count_in(4, 0.5);
    engine.pause();
    assert!(!engine.is_active());
    engine.start_count_in(4, 0.5);
    engine.seek(1.0);
    assert!(!engine.is_active());
}

/// An effect that crashes, like a broken capture or a bug in a block would.
struct Crashes;

impl Effect for Crashes {
    fn process(&mut self, _: &mut [f32], _: &mut [f32]) {
        panic!("test: this block always crashes");
    }
    fn reset(&mut self) {}
}

/// A crash inside a block must not take the audio thread (or the engine lock)
/// with it: that buffer is silent, playback stops, every chain is switched
/// off, and the engine can play again straight away (#41).
#[test]
fn a_crashing_block_is_caught_and_the_engine_recovers() {
    let mut engine = playing_engine(|e| {
        e.set_track_chain(0, Chain::from_effects(vec![Box::new(Crashes)]));
    });
    let (mut l, mut r) = (vec![0.5; 512], vec![0.5; 512]);
    assert!(
        !engine.render_guarded(&mut l, &mut r),
        "the crash is reported"
    );
    assert!(l.iter().chain(&r).all(|s| *s == 0.0), "silent buffer");
    assert!(!engine.is_playing(), "playback stopped");
    // The same engine, the same song: now without the broken block.
    engine.seek(0.0);
    engine.play();
    let (mut l, mut r) = (vec![0.0; 24_000], vec![0.0; 24_000]);
    assert!(
        engine.render_guarded(&mut l, &mut r),
        "no crash the second time"
    );
    assert!(l.iter().all(|s| s.is_finite()));
    assert!(rms(&l) > 0.001, "the song is audible again");
}

/// Eight, nine and ten string guitars reach very low pitches: the engine must
/// sound on every key a tuning can ask for (F#1 and lower), not just on the
/// usual guitar range (#43).
#[test]
fn very_low_notes_still_sound_and_stay_finite() {
    let q = 960;
    for key in [30u32, 28, 25, 20, 18] {
        let mut events = vec![[0, 0xC0, 30, 0]];
        events.push([0, 0x90, key, 110]);
        events.push([q * 2, 0x80, key, 0]);
        let song = Song::from_data(&SongData {
            division: q,
            events,
            tempos: vec![(0, 120.0)],
            metronome: vec![],
            tracks: vec![vec![0]],
            end_tick: q * 4,
        })
        .unwrap();
        let mut engine = Engine::new(sonivox(), RATE);
        engine.load(Arc::new(song)).unwrap();
        engine.play();
        let (l, r) = render(&mut engine, 1.0);
        assert!(l.iter().chain(&r).all(|s| s.is_finite()), "key {key}");
        assert!(rms(&l) > 0.0005, "key {key} is silent (rms {})", rms(&l));
    }
}

/// The monitor track (the live input): heard whether the song plays or not,
/// through its own chain, and part of mute and solo like any track.
mod monitor {
    use super::*;
    use smart_beat_lib::audio::monitor::{Monitor, MonitorParams, RING_CAPACITY, Reader, Ring};

    /// Renders `seconds` while an input callback delivers a 220 Hz tone in
    /// 128-sample buffers, as the input stream does.
    fn listen(engine: &mut Engine, ring: &Ring, seconds: f32) -> Vec<f32> {
        let frames = (seconds * RATE) as usize;
        let mut heard = Vec::with_capacity(frames);
        let (mut l, mut r) = (vec![0.0; 128], vec![0.0; 128]);
        let mut phase = 0usize;
        while heard.len() < frames {
            let tone: Vec<f32> = (phase..phase + 128)
                .map(|i| 0.5 * (std::f32::consts::TAU * 220.0 * i as f32 / RATE).sin())
                .collect();
            phase += 128;
            ring.push(&tone);
            engine.render(&mut l, &mut r);
            heard.extend_from_slice(&l);
        }
        heard
    }

    fn engine_with_monitor(params: MonitorParams) -> (Engine, Arc<Ring>) {
        let mut engine = Engine::new(sonivox(), RATE);
        engine.load(Arc::new(song())).unwrap();
        let ring = Arc::new(Ring::new(RING_CAPACITY));
        let mut monitor = Monitor::new(gain_chain(6.0), RATE, BLOCK);
        monitor.set_params(&params);
        monitor.set_reader(Some(Reader::new(ring.clone(), RATE, RATE)));
        engine.set_monitor(Some(monitor));
        (engine, ring)
    }

    fn frequency(signal: &[f32]) -> f32 {
        let crossings = signal
            .windows(2)
            .filter(|w| w[0] <= 0.0 && w[1] > 0.0)
            .count();
        crossings as f32 * RATE / signal.len() as f32
    }

    #[test]
    fn the_input_is_heard_while_the_song_is_stopped() {
        let (mut engine, ring) = engine_with_monitor(MonitorParams::default());
        assert!(!engine.is_playing());
        let heard = listen(&mut engine, &ring, 1.0);
        let steady = &heard[4_800..];
        assert!(rms(steady) > 0.1, "silent: {}", rms(steady));
        assert!((frequency(steady) - 220.0).abs() < 3.0);
        let meters = engine.take_meters();
        assert!(
            meters.monitor > 0.3 && meters.monitor_input > 0.45,
            "{meters:?}"
        );
        assert_eq!(meters.reduction.monitor.len(), MAX_TRACK_EFFECTS);
        // The song does not move while only the input plays.
        assert_eq!(engine.position(), 0.0);
    }

    #[test]
    fn switched_off_or_muted_it_is_silent() {
        for params in [
            MonitorParams {
                enabled: false,
                ..Default::default()
            },
            MonitorParams {
                mute: true,
                ..Default::default()
            },
        ] {
            let (mut engine, ring) = engine_with_monitor(params);
            let heard = listen(&mut engine, &ring, 0.5);
            assert!(rms(&heard[2_400..]) < 1e-6);
        }
    }

    #[test]
    fn solo_works_both_ways() {
        // A soloed track silences the monitor: with the song stopped, nothing is heard.
        let (mut engine, ring) = engine_with_monitor(MonitorParams::default());
        engine.set_mix(
            0,
            BusMix {
                solo: true,
                ..Default::default()
            },
        );
        let heard = listen(&mut engine, &ring, 0.5);
        assert!(rms(&heard[2_400..]) < 1e-6);

        // A soloed monitor silences the song: only the 220 Hz tone is left.
        let (mut engine, ring) = engine_with_monitor(MonitorParams {
            solo: true,
            ..Default::default()
        });
        engine.play();
        let heard = listen(&mut engine, &ring, 1.0);
        assert!((frequency(&heard[4_800..]) - 220.0).abs() < 3.0);
        assert!(engine.take_meters().tracks.iter().all(|&p| p == 0.0));
    }

    #[test]
    fn a_crash_bypasses_its_chain_too() {
        let (mut engine, ring) = engine_with_monitor(MonitorParams::default());
        let loud = rms(&listen(&mut engine, &ring, 0.5)[2_400..]);
        engine.quarantine();
        let dry = rms(&listen(&mut engine, &ring, 0.5)[2_400..]);
        // The 6 dB boost is gone; the input still plays.
        assert!(dry > 0.1 && dry < loud * 0.7, "{dry} vs {loud}");
    }
}

/// A mono-looking stereo tone at the engine's rate, `seconds` long (the sample browser's
/// preview, #232).
fn sample_tone(seconds: f32) -> Arc<smart_beat_lib::audio::backing::DecodedAudio> {
    let frames = (seconds * RATE) as usize;
    let left: Vec<f32> = (0..frames)
        .map(|i| (i as f32 / RATE * 440.0 * std::f32::consts::TAU).sin() * 0.5)
        .collect();
    Arc::new(smart_beat_lib::audio::backing::DecodedAudio {
        rate: RATE as u32,
        channels: 1,
        right: left.clone(),
        left,
    })
}

#[test]
fn a_sample_preview_plays_over_a_stopped_score_and_stops_by_itself() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.load(Arc::new(song())).unwrap();
    let before = engine.position();
    engine.start_sample_preview(sample_tone(0.5), 1.0).unwrap();
    assert!(engine.sample_preview_active());
    let (l, _) = render(&mut engine, 0.25);
    assert!(rms(&l) > 0.1, "the sample is audible");
    assert!(!engine.is_playing(), "a preview never starts the score");
    assert_eq!(engine.position(), before, "a preview never moves the score");
    let _ = render(&mut engine, 0.5);
    assert!(!engine.sample_preview_active(), "it ends at its end");
    let (after, _) = render(&mut engine, 0.1);
    assert!(rms(&after) < 1e-6);
}

#[test]
fn a_sample_preview_leaves_a_playing_score_exactly_as_it_was() {
    let mut plain = playing_engine(|_| {});
    let mut with_sample = playing_engine(|_| {});
    with_sample
        .start_sample_preview(sample_tone(1.0), 0.0)
        .unwrap();
    // Silent gain: the output must be bit for bit the score alone, and time must not move.
    let (a, _) = render(&mut plain, 0.5);
    let (b, _) = render(&mut with_sample, 0.5);
    assert_eq!(a, b);
    assert_eq!(plain.position(), with_sample.position());
    // Stopping the preview does not stop the score.
    with_sample.stop_sample_preview();
    assert!(with_sample.is_playing());
    assert!(!with_sample.sample_preview_active());
}

#[test]
fn the_sample_preview_has_its_own_volume_after_the_master() {
    let mut engine = Engine::new(sonivox(), RATE);
    engine.set_master_volume(0.1);
    engine.start_sample_preview(sample_tone(1.0), 1.0).unwrap();
    let (loud, _) = render(&mut engine, 0.2);
    engine.set_sample_preview_gain(0.25);
    let (quiet, _) = render(&mut engine, 0.2);
    assert!(rms(&loud) > 0.3, "the master volume does not colour it");
    assert!(rms(&quiet) < rms(&loud) * 0.4);
    assert!(rms(&quiet) > rms(&loud) * 0.15);
}

#[test]
fn a_sample_at_another_rate_is_refused_and_a_new_one_replaces_the_old() {
    let mut engine = Engine::new(sonivox(), RATE);
    let wrong = Arc::new(smart_beat_lib::audio::backing::DecodedAudio {
        rate: 44_100,
        channels: 1,
        left: vec![0.0; 10],
        right: vec![0.0; 10],
    });
    assert!(engine.start_sample_preview(wrong, 1.0).is_err());
    assert!(!engine.sample_preview_active());
    engine.start_sample_preview(sample_tone(2.0), 1.0).unwrap();
    engine.start_sample_preview(sample_tone(0.1), 1.0).unwrap();
    let _ = render(&mut engine, 0.3);
    assert!(
        !engine.sample_preview_active(),
        "the shorter one replaced it"
    );
}

#[test]
fn monitor_chain_latency_sums_monitor_and_master_chains() {
    use smart_beat_lib::audio::chain::{
        AssetSource, Chain, EffectConfig, EffectSlot, MAX_MASTER_EFFECTS, MAX_TRACK_EFFECTS,
    };
    use smart_beat_lib::audio::dsp::convolver::{IrSpectrum, PARTITION};
    use smart_beat_lib::audio::dsp::limiter::LimiterParams;
    use smart_beat_lib::audio::engine::BLOCK;
    use smart_beat_lib::audio::monitor::Monitor;
    use smart_beat_lib::audio::plugin::PluginPool;

    struct OneIr(Arc<IrSpectrum>);
    impl AssetSource for OneIr {
        fn impulse_response(&self, _id: &str) -> Option<Arc<IrSpectrum>> {
            Some(self.0.clone())
        }
        fn amp_model(&self, _id: &str) -> Option<Arc<nam_rs::NamModel>> {
            None
        }
    }

    let mut engine = Engine::new(sonivox(), RATE);
    assert_eq!(engine.monitor_chain_latency_samples(), 0);

    let assets = OneIr(Arc::new(IrSpectrum::new(&[1.0])));
    let plugins = PluginPool::default();
    let cab = EffectSlot {
        enabled: true,
        effect: EffectConfig::Cab {
            ir: "test-ir".into(),
        },
    };
    let monitor_chain = Chain::build(&[cab], MAX_TRACK_EFFECTS, RATE, BLOCK, &assets, &plugins);
    assert_eq!(monitor_chain.latency_samples(), PARTITION as u32);
    engine.set_monitor(Some(Monitor::new(monitor_chain, RATE, BLOCK)));
    assert_eq!(engine.monitor_chain_latency_samples(), PARTITION as u32);

    let limiter = EffectSlot {
        enabled: true,
        effect: EffectConfig::Limiter(LimiterParams {
            lookahead_ms: 2.0,
            ..LimiterParams::default()
        }),
    };
    let master_chain = Chain::build(
        &[limiter],
        MAX_MASTER_EFFECTS,
        RATE,
        BLOCK,
        &assets,
        &plugins,
    );
    let master_latency = master_chain.latency_samples();
    assert!(master_latency > 0);
    engine.set_master_chain(master_chain);
    assert_eq!(
        engine.monitor_chain_latency_samples(),
        PARTITION as u32 + master_latency
    );
}
