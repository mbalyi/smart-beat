//! The native audio engine: one synthesizer per track (all sharing one
//! SoundFont), each with its own bus, mixed into a master bus with its own
//! chain, plus the audio track (a recording synced to the score).
//!
//! A track bus runs: synthesizer (or, for a drum track split into elements,
//! one synthesizer per kit piece with its own volume, pan, mute, solo and
//! meter) → the effect chain of the active sound → channel EQ → volume and
//! pan (from the mixer, or from automation) with click-free gain ramps.
//!
//! The monitor track (the live input, see `monitor.rs`) plays on its own bus
//! next to the tracks, whether the song plays or not.
//!
//! [`Engine::render`] is plain code with no I/O: the audio output calls it
//! from its callback, and tests and exports call it directly (offline).

use std::sync::Arc;

use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};

use super::kits::LoadedKit;
use super::kits::sampler::SfzSampler;
use serde::{Deserialize, Serialize};

use super::backing::DecodedAudio;
use super::chain::{Chain, ChainPlayer, EffectSlot, MAX_MASTER_EFFECTS};
use super::dsp::Effect;
use super::dsp::db_to_gain;
use super::dsp::eq::Eq;
use super::lanes::{LaneMixer, PreparedLanes};
use super::mixing::{Automation, TrackEq, mix_into, pan_gains};
use super::monitor::Monitor;
use super::song::Song;

/// Frames rendered at a time; events are placed with this precision.
pub const BLOCK: usize = 64;
/// Synth voices per track.
pub const POLYPHONY: usize = 64;
/// Voices per drum element (a kit piece rarely rings more than a few at once).
const ELEMENT_POLYPHONY: usize = 16;
/// How long playback continues after the last bar (release tails).
const TAIL_SECONDS: f64 = 1.5;

/// The sound of the metronome and count-in clicks (#182).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClickSound {
    /// A short sine beep.
    #[default]
    Classic,
    /// A dry, high wood tick.
    Woodblock,
    /// Two inharmonic square tones, like a cowbell.
    Cowbell,
    /// A ringing bell with overtones.
    Bell,
}

impl ClickSound {
    /// How long a click rings, in seconds.
    pub fn seconds(self) -> f64 {
        match self {
            Self::Classic => 0.03,
            Self::Woodblock => 0.04,
            Self::Cowbell => 0.12,
            Self::Bell => 0.25,
        }
    }

    /// One sample of a click `t` seconds after it started (before the volume);
    /// the first beat of a bar is accented with a higher pitch.
    pub fn sample(self, accent: bool, t: f64) -> f32 {
        let tau = std::f64::consts::TAU;
        let len = self.seconds();
        let linear = (1.0 - t / len).max(0.0);
        let value = match self {
            Self::Classic => {
                let f = if accent { 1_760.0 } else { 1_320.0 };
                (t * f * tau).sin() * linear * 0.3
            }
            Self::Woodblock => {
                let f = if accent { 2_400.0 } else { 1_800.0 };
                let decay = (-t * 110.0).exp();
                ((t * f * tau).sin() + 0.4 * (t * f * 2.3 * tau).sin()) * decay * linear * 0.3
            }
            Self::Cowbell => {
                let k = if accent { 1.25 } else { 1.0 };
                let square = |f: f64| {
                    if (t * f * k * tau).sin() >= 0.0 {
                        1.0
                    } else {
                        -1.0
                    }
                };
                (square(540.0) + square(800.0)) * 0.5 * (-t * 28.0).exp() * linear * 0.2
            }
            Self::Bell => {
                let f = if accent { 1_568.0 } else { 1_175.0 };
                let partials = (t * f * tau).sin()
                    + 0.5 * (t * f * 2.76 * tau).sin()
                    + 0.25 * (t * f * 5.4 * tau).sin();
                partials * (-t * 16.0).exp() * linear * 0.2
            }
        };
        value as f32
    }
}
/// Crossfade when automation switches a track to another sound.
const SOUND_FADE_MS: f32 = 30.0;
/// Sounds (effect chains) per track.
pub const MAX_SOUNDS: usize = 8;
/// Drum element groups per drum track.
pub const MAX_DRUM_ELEMENTS: usize = 24;
/// Focus/trim range in dB.
pub const MAX_TRIM_DB: f32 = 24.0;
const PERCUSSION_CHANNEL: u8 = 9;

/// Mixer state of one track bus (the same values as the score's mixer).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusMix {
    /// 0…1 (a gain multiplier on top of the volume written in the score).
    pub volume: f32,
    /// -1 (left) … 1 (right), applied on top of the score's pan.
    #[serde(default)]
    pub pan: f32,
    pub mute: bool,
    pub solo: bool,
    /// Extra gain in dB (the focus switch boosts one track and cuts the rest).
    #[serde(default)]
    pub trim_db: f32,
}

impl Default for BusMix {
    fn default() -> Self {
        Self {
            volume: 1.0,
            pan: 0.0,
            mute: false,
            solo: false,
            trim_db: 0.0,
        }
    }
}

impl BusMix {
    fn clamped(self) -> Self {
        let finite = |v: f32, d: f32| if v.is_finite() { v } else { d };
        Self {
            volume: finite(self.volume, 1.0).clamp(0.0, 1.0),
            pan: finite(self.pan, 0.0).clamp(-1.0, 1.0),
            trim_db: finite(self.trim_db, 0.0).clamp(-MAX_TRIM_DB, MAX_TRIM_DB),
            ..self
        }
    }
}

/// What plays a track or a drum piece: the SoundFont synthesizer, or the
/// sampler of an imported SFZ kit (#40).
pub trait Instrument: Send {
    fn midi(&mut self, channel: i32, command: i32, data1: i32, data2: i32);
    fn render(&mut self, left: &mut [f32], right: &mut [f32]);
    fn reset(&mut self);
    fn note_off_all(&mut self, immediate: bool);
}

impl Instrument for Synthesizer {
    fn midi(&mut self, channel: i32, command: i32, data1: i32, data2: i32) {
        self.process_midi_message(channel, command, data1, data2);
    }
    fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        Synthesizer::render(self, left, right);
    }
    fn reset(&mut self) {
        Synthesizer::reset(self);
    }
    fn note_off_all(&mut self, immediate: bool) {
        Synthesizer::note_off_all(self, immediate);
    }
}

impl Instrument for SfzSampler {
    fn midi(&mut self, _channel: i32, command: i32, data1: i32, data2: i32) {
        match command {
            0x90 => self.note_on(data1.clamp(0, 127) as u8, data2.clamp(0, 127) as u8),
            // All sound off / all notes off.
            0xb0 if data1 == 120 => SfzSampler::note_off_all(self, true),
            0xb0 if data1 == 123 => SfzSampler::note_off_all(self, false),
            _ => {}
        }
    }
    fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        SfzSampler::render(self, left, right);
    }
    fn reset(&mut self) {
        SfzSampler::reset(self);
    }
    fn note_off_all(&mut self, immediate: bool) {
        SfzSampler::note_off_all(self, immediate);
    }
}

/// Creates synthesizers off the audio thread (the engine lock is not needed).
#[derive(Clone)]
pub struct SynthSource {
    sound_font: Arc<SoundFont>,
    sample_rate: f32,
    /// The drum kit the track plays (none: the SoundFont's own kit).
    kit: Option<Arc<LoadedKit>>,
}

impl SynthSource {
    /// The same source, playing `kit` (an imported drum kit, #40).
    pub fn with_kit(mut self, kit: Option<Arc<LoadedKit>>) -> Self {
        self.kit = kit;
        self
    }

    /// What plays a track or a drum piece.
    pub fn instrument(&self, polyphony: usize) -> Result<Box<dyn Instrument>, String> {
        Ok(match self.kit.as_deref() {
            Some(LoadedKit::Sfz(kit)) => {
                Box::new(SfzSampler::new(kit.clone(), self.sample_rate, polyphony))
            }
            Some(LoadedKit::SoundFont(font)) => {
                Box::new(Self::synth_from(font, self.sample_rate, polyphony)?)
            }
            None => Box::new(self.synth(polyphony)?),
        })
    }

    fn synth_from(
        font: &Arc<SoundFont>,
        rate: f32,
        polyphony: usize,
    ) -> Result<Synthesizer, String> {
        let mut settings = SynthesizerSettings::new(rate as i32);
        settings.block_size = BLOCK;
        settings.maximum_polyphony = polyphony;
        // Reverb and chorus are left to the effect chains.
        settings.enable_reverb_and_chorus = false;
        Synthesizer::new(font, &settings).map_err(|e| e.to_string())
    }

    fn synth(&self, polyphony: usize) -> Result<Synthesizer, String> {
        Self::synth_from(&self.sound_font, self.sample_rate, polyphony)
    }

    /// A drum kit split into element groups: `groups[i]` lists the MIDI keys
    /// of element `i`. Keys in no group play on an extra "other" element.
    pub fn drum_split(&self, groups: &[Vec<u8>]) -> Result<DrumSplit, String> {
        if groups.len() > MAX_DRUM_ELEMENTS {
            return Err(format!(
                "A drum kit has at most {MAX_DRUM_ELEMENTS} elements"
            ));
        }
        let other = groups.len() as u8;
        let mut route = [other; 128];
        for (i, keys) in groups.iter().enumerate() {
            for &key in keys {
                if let Some(slot) = route.get_mut(key as usize) {
                    *slot = i as u8;
                }
            }
        }
        let elements = (0..=groups.len())
            .map(|_| {
                Ok(DrumElement {
                    synth: self.instrument(ELEMENT_POLYPHONY)?,
                    mix: BusMix::default(),
                    left: vec![0.0; BLOCK],
                    right: vec![0.0; BLOCK],
                    gains: None,
                    peak: 0.0,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(DrumSplit {
            groups: groups.to_vec(),
            elements,
            route,
            stereo: true,
        })
    }
}

struct DrumElement {
    synth: Box<dyn Instrument>,
    mix: BusMix,
    left: Vec<f32>,
    right: Vec<f32>,
    gains: Option<(f32, f32)>,
    peak: f32,
}

/// A drum track played as one synthesizer per kit piece, so each piece has
/// its own fader, pan, mute, solo and meter.
pub struct DrumSplit {
    groups: Vec<Vec<u8>>,
    elements: Vec<DrumElement>,
    /// Element index of every MIDI key.
    route: [u8; 128],
    stereo: bool,
}

impl DrumSplit {
    pub fn groups(&self) -> &[Vec<u8>] {
        &self.groups
    }

    fn dispatch(&mut self, status: u8, data1: u8, data2: u8) {
        let channel = (status & 0x0f) as i32;
        let command = (status & 0xf0) as i32;
        if matches!(command, 0x80 | 0x90) {
            let element = self.route[(data1 & 0x7f) as usize] as usize;
            if let Some(e) = self.elements.get_mut(element) {
                e.synth.midi(channel, command, data1 as i32, data2 as i32);
            }
        } else {
            for e in &mut self.elements {
                e.synth.midi(channel, command, data1 as i32, data2 as i32);
            }
        }
    }

    /// Renders every element into `out` (which it overwrites).
    fn render(&mut self, out: (&mut [f32], &mut [f32])) {
        let n = out.0.len();
        out.0.fill(0.0);
        out.1.fill(0.0);
        let solo = self.elements.iter().any(|e| e.mix.solo);
        for e in &mut self.elements {
            let (l, r) = (&mut e.left[..n], &mut e.right[..n]);
            e.synth.render(l, r);
            if !self.stereo {
                for (a, b) in l.iter_mut().zip(r.iter_mut()) {
                    let m = 0.5 * (*a + *b);
                    *a = m;
                    *b = m;
                }
            }
            let audible = !e.mix.mute && (!solo || e.mix.solo);
            let gain = if audible {
                e.mix.volume * db_to_gain(e.mix.trim_db)
            } else {
                0.0
            };
            let target = pan_gains(gain, if self.stereo { e.mix.pan } else { 0.0 });
            let peak = mix_into(
                (&e.left[..n], &e.right[..n]),
                (&mut *out.0, &mut *out.1),
                e.gains.unwrap_or(target),
                target,
            );
            e.gains = Some(target);
            e.peak = e.peak.max(peak);
        }
    }

    fn reset(&mut self) {
        for e in &mut self.elements {
            e.synth.reset();
            e.gains = None;
        }
    }

    fn note_off_all(&mut self) {
        for e in &mut self.elements {
            e.synth.note_off_all(false);
        }
    }
}

struct TrackBus {
    synth: Box<dyn Instrument>,
    /// The imported drum kit the track plays, if any (#40).
    kit: Option<Arc<LoadedKit>>,
    drums: Option<DrumSplit>,
    /// One chain per sound; `sounds[active]` plays.
    sounds: Vec<ChainPlayer>,
    active: usize,
    /// The sound being faded out after a switch, and how far the fade is.
    fading: Option<(usize, usize)>,
    /// (song seconds, sound) switches, sorted.
    switches: Vec<(f64, usize)>,
    eq: Option<Eq>,
    automation: Automation,
    mix: BusMix,
    left: Vec<f32>,
    right: Vec<f32>,
    scratch: [Vec<f32>; 2],
    /// Gains applied at the end of the last block (ramped from there; none
    /// after a load or seek, when the first block starts at its target).
    gains: Option<(f32, f32)>,
    /// Peak level since the meters were last read.
    peak: f32,
}

impl TrackBus {
    fn sound_at(&self, seconds: f64) -> usize {
        let i = self.switches.partition_point(|s| s.0 <= seconds);
        let sound = if i == 0 { 0 } else { self.switches[i - 1].1 };
        sound.min(self.sounds.len().saturating_sub(1))
    }

    fn reset(&mut self) {
        self.synth.reset();
        if let Some(drums) = &mut self.drums {
            drums.reset();
        }
        for sound in &mut self.sounds {
            sound.reset();
        }
        self.fading = None;
        self.gains = None;
        if let Some(eq) = &mut self.eq {
            eq.reset();
        }
    }

    /// Runs the active sound's chain (crossfading from the previous sound
    /// right after an automated switch).
    fn process_chain(&mut self, n: usize, fade_len: usize) {
        let (l, r) = (&mut self.left[..n], &mut self.right[..n]);
        let Some((from, pos)) = self.fading else {
            self.sounds[self.active].process(l, r);
            return;
        };
        let [old_l, old_r] = &mut self.scratch;
        old_l[..n].copy_from_slice(l);
        old_r[..n].copy_from_slice(r);
        self.sounds[from].process(&mut old_l[..n], &mut old_r[..n]);
        self.sounds[self.active].process(l, r);
        for i in 0..n {
            let t = ((pos + i) as f32 / fade_len as f32).min(1.0);
            l[i] = l[i] * t + old_l[i] * (1.0 - t);
            r[i] = r[i] * t + old_r[i] * (1.0 - t);
        }
        self.fading = (pos + n < fade_len).then_some((from, pos + n));
    }
}

/// What the UI shows while playing.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Meters {
    pub tracks: Vec<f32>,
    pub master: f32,
    /// Per track: the levels of its drum elements (empty unless split).
    pub drums: Vec<Vec<f32>>,
    /// Each audio lane after its fader, by lane id (folders left out).
    pub lanes: Vec<(String, f32)>,
    /// The monitor track, after its fader.
    pub monitor: f32,
    /// The monitor track's input, before its effects (is anything coming in?).
    pub monitor_input: f32,
    /// Gain reduction of compressors and limiters (#39).
    pub reduction: Reduction,
}

/// Gain reduction (dB, ≥ 0) of every pedalboard slot since the meters were
/// last read: per track (its playing sound's chain) and the master chain.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reduction {
    pub tracks: Vec<Vec<f32>>,
    pub master: Vec<f32>,
    /// The monitor track's chain (empty without a monitor track).
    pub monitor: Vec<f32>,
}

/// A sample from the browser being played (#232).
struct SamplePreview {
    audio: Arc<DecodedAudio>,
    pos: usize,
}

fn clean_gain(gain: f32) -> f32 {
    if gain.is_finite() {
        gain.clamp(0.0, 1.0)
    } else {
        1.0
    }
}

pub struct Engine {
    sample_rate: f32,
    sound_font: Arc<SoundFont>,
    song: Option<Arc<Song>>,
    tracks: Vec<TrackBus>,
    master: ChainPlayer,
    master_volume: f32,
    master_pan: f32,
    master_gains: (f32, f32),
    lanes: Option<LaneMixer>,
    /// The live input with its own chain (none: no monitor track).
    monitor: Option<Monitor>,
    /// Song time in seconds.
    position: f64,
    next_event: usize,
    next_click: usize,
    playing: bool,
    rate: f64,
    loop_range: Option<(f64, f64)>,
    metronome_volume: f32,
    click_sound: ClickSound,
    /// Seconds since the current click started.
    click_time: f64,
    click_left: f64,
    click_accent: bool,
    /// A count-in click sounds even with the metronome off: its own volume.
    click_forced: Option<f32>,
    /// Clicks before the song starts (see [`Engine::start_count_in`]).
    count_in: Option<CountIn>,
    /// Frames rendered since the engine started: its clock, for starts at an exact moment.
    frames_rendered: u64,
    /// The frame at which the song starts to play (see [`Engine::play_at`]).
    pending_start: Option<u64>,
    /// Clicks before every loop (#83): beats, and a beat's length in the song at normal
    /// speed (seconds). The speed in force when the loop starts again sets the real length.
    loop_count_in: Option<(u32, f64)>,
    /// Loops played to the end since the last [`Engine::take_loops`].
    loops: u32,
    master_peak: f32,
    sound_fade: usize,
    /// Plays single notes the user picks (drum kit preview), on the master bus.
    preview: Option<Synthesizer>,
    preview_buf: [Vec<f32>; 2],
    /// A sample from the sample browser, played after the master chain with its own gain so
    /// the score, its position and the lanes are left alone (#232).
    sample_preview: Option<SamplePreview>,
    sample_preview_gain: f32,
    master_buf: [Vec<f32>; 2],
}

/// The clicks played before the song starts.
struct CountIn {
    clicks_left: u32,
    total: u32,
    /// Seconds until the next click (or, after the last one, until the song).
    until_next: f64,
    beat: f64,
}

impl Engine {
    pub fn new(sound_font: Arc<SoundFont>, sample_rate: f32) -> Self {
        Self {
            sample_rate,
            sound_font,
            song: None,
            tracks: Vec::new(),
            master: ChainPlayer::new(Chain::empty(), sample_rate, BLOCK),
            master_volume: 1.0,
            master_pan: 0.0,
            master_gains: (1.0, 1.0),
            lanes: None,
            monitor: None,
            position: 0.0,
            next_event: 0,
            next_click: 0,
            playing: false,
            rate: 1.0,
            loop_range: None,
            metronome_volume: 0.0,
            click_sound: ClickSound::default(),
            click_time: 0.0,
            click_left: 0.0,
            click_accent: false,
            click_forced: None,
            count_in: None,
            loop_count_in: None,
            frames_rendered: 0,
            pending_start: None,
            loops: 0,
            master_peak: 0.0,
            sound_fade: ((SOUND_FADE_MS * 0.001 * sample_rate) as usize).max(1),
            preview: None,
            preview_buf: [vec![0.0; BLOCK], vec![0.0; BLOCK]],
            sample_preview: None,
            sample_preview_gain: 1.0,
            master_buf: [vec![0.0; BLOCK], vec![0.0; BLOCK]],
        }
    }

    /// Plays one note now (e.g. a drum from the kit picker), whether or not
    /// the song plays. Allocates the preview synthesizer the first time.
    pub fn preview(&mut self, channel: u8, key: u8, velocity: u8) -> Result<(), String> {
        if self.preview.is_none() {
            self.preview = Some(self.synth_source().synth(POLYPHONY)?);
        }
        let synth = self.preview.as_mut().expect("just created");
        let channel = (channel & 0x0f) as i32;
        synth.note_off_all_channel(channel, false);
        synth.process_midi_message(channel, 0x90, key.min(127) as i32, velocity.min(127) as i32);
        Ok(())
    }

    /// Plays one note with an instrument (a GM program) now: the reference note of a string
    /// when tuning (#83).
    pub fn preview_with(
        &mut self,
        channel: u8,
        program: u8,
        key: u8,
        velocity: u8,
    ) -> Result<(), String> {
        if self.preview.is_none() {
            self.preview = Some(self.synth_source().synth(POLYPHONY)?);
        }
        let synth = self.preview.as_mut().expect("just created");
        synth.process_midi_message((channel & 0x0f) as i32, 0xc0, program.min(127) as i32, 0);
        self.preview(channel, key, velocity)
    }

    /// Plays a decoded sample now, once, whether or not the song plays. `audio` must be at the
    /// engine's sample rate. Replaces a sample that is still playing.
    pub fn start_sample_preview(
        &mut self,
        audio: Arc<DecodedAudio>,
        gain: f32,
    ) -> Result<(), String> {
        if audio.rate as f32 != self.sample_rate {
            return Err("The sample is not at the output's sample rate".into());
        }
        self.sample_preview_gain = clean_gain(gain);
        self.sample_preview = Some(SamplePreview { audio, pos: 0 });
        Ok(())
    }

    pub fn stop_sample_preview(&mut self) {
        self.sample_preview = None;
    }

    pub fn set_sample_preview_gain(&mut self, gain: f32) {
        self.sample_preview_gain = clean_gain(gain);
    }

    /// Whether a sample is still playing (it stops by itself at its end).
    pub fn sample_preview_active(&self) -> bool {
        self.sample_preview.is_some()
    }

    /// Lets the previewed notes of a channel ring out.
    pub fn preview_stop(&mut self, channel: u8) {
        if let Some(synth) = self.preview.as_mut() {
            synth.note_off_all_channel((channel & 0x0f) as i32, false);
        }
    }

    pub fn sample_rate(&self) -> f32 {
        self.sample_rate
    }

    pub fn synth_source(&self) -> SynthSource {
        SynthSource {
            sound_font: self.sound_font.clone(),
            sample_rate: self.sample_rate,
            kit: None,
        }
    }

    /// The source of a track's instruments: with the drum kit it plays.
    pub fn synth_source_for(&self, track: usize) -> SynthSource {
        self.synth_source()
            .with_kit(self.tracks.get(track).and_then(|t| t.kit.clone()))
    }

    /// The drum groups of a track's drum mixer, if it has one.
    pub fn drum_groups(&self, track: usize) -> Option<Vec<Vec<u8>>> {
        self.tracks
            .get(track)?
            .drums
            .as_ref()
            .map(|d| d.groups.clone())
    }

    /// Switches a track to another drum kit (#40), with its instrument (and
    /// drum mixer) built for that kit off the audio thread. Returns what it
    /// replaced, to be dropped outside the lock.
    pub fn set_track_kit(
        &mut self,
        track: usize,
        kit: Option<Arc<LoadedKit>>,
        instrument: Box<dyn Instrument>,
        split: Option<DrumSplit>,
    ) -> Option<(Box<dyn Instrument>, Option<DrumSplit>)> {
        let song = self.song.clone();
        let next_event = self.next_event;
        let bus = self.tracks.get_mut(track)?;
        bus.kit = kit;
        let mut old_synth = std::mem::replace(&mut bus.synth, instrument);
        old_synth.note_off_all(true);
        // A new drum mixer for the kit replaces the old one (none: keep it for now).
        let old_split = split.and_then(|s| bus.drums.replace(s));
        // Program and controller changes so far go to the new instruments.
        if let Some(song) = song {
            for event in &song.events[..next_event.min(song.events.len())] {
                if event.track as usize == track && !event.is_note() {
                    let (ch, cmd) = ((event.status & 0x0f) as i32, (event.status & 0xf0) as i32);
                    bus.synth
                        .midi(ch, cmd, event.data1 as i32, event.data2 as i32);
                    if let Some(drums) = &mut bus.drums {
                        drums.dispatch(event.status, event.data1, event.data2);
                    }
                }
            }
        }
        Some((old_synth, old_split))
    }

    pub fn song(&self) -> Option<&Arc<Song>> {
        self.song.as_ref()
    }

    /// Loads a song with one bus per track. Allocates.
    pub fn load(&mut self, song: Arc<Song>) -> Result<(), String> {
        let source = self.synth_source();
        let mut tracks = Vec::with_capacity(song.track_channels.len());
        for _ in &song.track_channels {
            tracks.push(TrackBus {
                synth: source.instrument(POLYPHONY)?,
                kit: None,
                drums: None,
                sounds: vec![ChainPlayer::new(Chain::empty(), self.sample_rate, BLOCK)],
                active: 0,
                fading: None,
                switches: Vec::new(),
                eq: None,
                automation: Automation::default(),
                mix: BusMix::default(),
                left: vec![0.0; BLOCK],
                right: vec![0.0; BLOCK],
                scratch: [vec![0.0; BLOCK], vec![0.0; BLOCK]],
                gains: None,
                peak: 0.0,
            });
        }
        self.tracks = tracks;
        self.song = Some(song);
        self.playing = false;
        self.seek(0.0);
        Ok(())
    }

    pub fn duration(&self) -> f64 {
        self.song.as_ref().map_or(0.0, |s| s.duration)
    }

    pub fn position(&self) -> f64 {
        self.position
    }

    pub fn is_playing(&self) -> bool {
        self.playing
    }

    pub fn play(&mut self) {
        self.pending_start = None;
        if self.song.is_some() {
            self.playing = true;
        }
    }

    /// Frames rendered since the engine started (its clock).
    pub fn clock_frames(&self) -> u64 {
        self.frames_rendered
    }

    /// Starts playing when the engine's clock reaches `frame`, at that exact frame (a moment
    /// that has passed: at once). A player that plays the notes with another synthesizer starts
    /// the audio lanes this way, in time with it. Pause, play and a count-in cancel it.
    pub fn play_at(&mut self, frame: u64) {
        if self.song.is_none() {
            return;
        }
        self.count_in = None;
        self.pending_start = Some(frame);
    }

    /// Clicks `beats` times, `beat_seconds` apart (real time), then plays. The
    /// song starts exactly one beat after the last click.
    pub fn start_count_in(&mut self, beats: u32, beat_seconds: f64) {
        if self.song.is_none() {
            return;
        }
        if beats == 0 || !beat_seconds.is_finite() || beat_seconds <= 0.0 {
            self.play();
            return;
        }
        self.playing = false;
        self.pending_start = None;
        self.count_in = Some(CountIn {
            clicks_left: beats,
            total: beats,
            until_next: 0.0,
            beat: beat_seconds,
        });
    }

    /// True while the song plays or its count-in clicks.
    pub fn is_active(&self) -> bool {
        self.playing || self.count_in.is_some()
    }

    pub fn pause(&mut self) {
        self.count_in = None;
        self.pending_start = None;
        self.playing = false;
        for track in &mut self.tracks {
            track.synth.note_off_all(false);
            if let Some(drums) = &mut track.drums {
                drums.note_off_all();
            }
        }
    }

    pub fn set_rate(&mut self, rate: f64) {
        self.rate = if rate.is_finite() {
            rate.clamp(0.1, 4.0)
        } else {
            1.0
        };
    }

    pub fn set_loop(&mut self, range: Option<(f64, f64)>) {
        self.loop_range = range.filter(|(a, b)| a.is_finite() && b.is_finite() && b > a);
    }

    /// Counts in before every loop (`None`: only before playing), see `loop_count_in`.
    pub fn set_loop_count_in(&mut self, count_in: Option<(u32, f64)>) {
        self.loop_count_in =
            count_in.filter(|(beats, beat)| *beats > 0 && beat.is_finite() && *beat > 0.0);
    }

    /// Loops played to the end since the last call (the Speed Trainer counts them).
    pub fn take_loops(&mut self) -> u32 {
        std::mem::take(&mut self.loops)
    }

    pub fn set_metronome_volume(&mut self, volume: f32) {
        self.metronome_volume = volume.clamp(0.0, 3.0);
    }

    /// The sound of the next clicks (a click already ringing finishes as it began).
    pub fn set_click_sound(&mut self, sound: ClickSound) {
        self.click_sound = sound;
    }

    pub fn set_master_volume(&mut self, volume: f32) {
        self.master_volume = volume.clamp(0.0, 1.0);
    }

    pub fn set_master_pan(&mut self, pan: f32) {
        self.master_pan = if pan.is_finite() {
            pan.clamp(-1.0, 1.0)
        } else {
            0.0
        };
    }

    pub fn set_mix(&mut self, track: usize, mix: BusMix) {
        if let Some(bus) = self.tracks.get_mut(track) {
            bus.mix = mix.clamped();
        }
    }

    /// Crossfades a track's first sound to a new chain; returns the old one to
    /// drop elsewhere.
    pub fn set_track_chain(&mut self, track: usize, chain: Chain) -> Option<Chain> {
        self.set_sound_chain(track, 0, chain)
    }

    /// Crossfades sound `sound` of a track to a new chain (adding sounds up to
    /// `sound` if needed).
    pub fn set_sound_chain(&mut self, track: usize, sound: usize, chain: Chain) -> Option<Chain> {
        if sound >= MAX_SOUNDS {
            return Some(chain);
        }
        let rate = self.sample_rate;
        let bus = self.tracks.get_mut(track)?;
        while bus.sounds.len() <= sound {
            bus.sounds
                .push(ChainPlayer::new(Chain::empty(), rate, BLOCK));
        }
        bus.sounds[sound].replace(chain)
    }

    /// Applies new parameters to a running chain without rebuilding it (see
    /// [`Chain::update`]); false if it must be rebuilt.
    pub fn update_sound_chain(
        &mut self,
        track: Option<usize>,
        sound: usize,
        slots: &[EffectSlot],
        limit: usize,
    ) -> bool {
        match track {
            None => self.master.update(slots, limit),
            Some(t) => self
                .tracks
                .get_mut(t)
                .and_then(|bus| bus.sounds.get_mut(sound))
                .is_some_and(|player| player.update(slots, limit)),
        }
    }

    /// Keeps the first `count` sounds of a track (at least one).
    pub fn set_sound_count(&mut self, track: usize, count: usize) -> Vec<ChainPlayer> {
        let Some(bus) = self.tracks.get_mut(track) else {
            return Vec::new();
        };
        let count = count.clamp(1, MAX_SOUNDS);
        let removed = if bus.sounds.len() > count {
            bus.sounds.split_off(count)
        } else {
            Vec::new()
        };
        if bus.active >= count {
            bus.active = 0;
        }
        bus.fading = bus.fading.filter(|(from, _)| *from < count);
        removed
    }

    /// Sound switches of a track: (song seconds, sound index).
    pub fn set_sound_switches(&mut self, track: usize, mut switches: Vec<(f64, usize)>) {
        let position = self.position;
        if let Some(bus) = self.tracks.get_mut(track) {
            switches.retain(|s| s.0.is_finite());
            switches.sort_by(|a, b| a.0.total_cmp(&b.0));
            bus.switches = switches;
            if !self.playing {
                bus.active = bus.sound_at(position);
                bus.fading = None;
            }
        }
    }

    pub fn set_automation(&mut self, track: usize, automation: Automation) {
        if let Some(bus) = self.tracks.get_mut(track) {
            bus.automation = automation;
        }
    }

    /// The channel EQ of a track (flat removes it).
    pub fn set_track_eq(&mut self, track: usize, eq: &TrackEq) {
        let rate = self.sample_rate;
        if let Some(bus) = self.tracks.get_mut(track) {
            if eq.is_flat() {
                bus.eq = None;
            } else if !bus.eq.as_mut().is_some_and(|e| e.set_bands(&eq.bands())) {
                bus.eq = Some(Eq::new(&eq.bands(), rate));
            }
        }
    }

    /// Splits a drum track into elements (or joins it back with `None`). The
    /// new synthesizers get the controllers and programs of the song so far.
    pub fn set_drum_split(&mut self, track: usize, split: Option<DrumSplit>) -> Option<DrumSplit> {
        let song = self.song.clone();
        let next_event = self.next_event;
        let bus = self.tracks.get_mut(track)?;
        let old = std::mem::replace(&mut bus.drums, split);
        if let (Some(drums), Some(song)) = (&mut bus.drums, song) {
            for event in &song.events[..next_event.min(song.events.len())] {
                if event.track as usize == track && !event.is_note() {
                    drums.dispatch(event.status, event.data1, event.data2);
                }
            }
        }
        if old.is_some() || bus.drums.is_some() {
            bus.synth.note_off_all(true);
        }
        old
    }

    pub fn has_drum_split(&self, track: usize, groups: &[Vec<u8>]) -> bool {
        self.tracks
            .get(track)
            .and_then(|b| b.drums.as_ref())
            .is_some_and(|d| d.groups == groups)
    }

    /// Volume, pan, mute and solo of each element (the last one is "other").
    pub fn set_drum_mix(&mut self, track: usize, mixes: &[BusMix], stereo: bool) {
        if let Some(drums) = self.tracks.get_mut(track).and_then(|b| b.drums.as_mut()) {
            drums.stereo = stereo;
            for (element, mix) in drums.elements.iter_mut().zip(mixes) {
                element.mix = mix.clamped();
            }
        }
    }

    pub fn set_master_chain(&mut self, chain: Chain) -> Option<Chain> {
        self.master.replace(chain)
    }

    /// Installs, replaces or removes (`None`) the audio lanes; returns what to drop off the
    /// audio thread.
    pub fn set_lanes(
        &mut self,
        prepared: Option<PreparedLanes>,
    ) -> Vec<Box<dyn std::any::Any + Send>> {
        match (prepared, &mut self.lanes) {
            (Some(prepared), Some(lanes)) => lanes.replace(prepared),
            (Some(prepared), None) => {
                let mut lanes = LaneMixer::new(prepared, self.sample_rate);
                lanes.reset();
                self.lanes = Some(lanes);
                Vec::new()
            }
            (None, _) => self
                .lanes
                .take()
                .map(|l| Box::new(l) as Box<dyn std::any::Any + Send>)
                .into_iter()
                .collect(),
        }
    }

    /// Where the last clip ends, in song seconds (export renders until then).
    pub fn lanes_end(&self) -> f64 {
        self.lanes.as_ref().map_or(0.0, LaneMixer::end_song_seconds)
    }

    /// Adds, replaces or removes the monitor track; returns the old one to
    /// drop elsewhere.
    pub fn set_monitor(&mut self, monitor: Option<Monitor>) -> Option<Monitor> {
        std::mem::replace(&mut self.monitor, monitor)
    }

    pub fn monitor(&self) -> Option<&Monitor> {
        self.monitor.as_ref()
    }

    pub fn monitor_mut(&mut self) -> Option<&mut Monitor> {
        self.monitor.as_mut()
    }

    /// Processing latency added by the monitor track's chain plus the master bus.
    pub fn monitor_chain_latency_samples(&self) -> u32 {
        let monitor = self
            .monitor
            .as_ref()
            .map_or(0, |m| m.chain().latency_samples());
        monitor.saturating_add(self.master.current().latency_samples())
    }

    /// Jumps to `seconds`: stops sounding notes and restores every channel's
    /// controllers, program and pitch bend as they are at that point.
    pub fn seek(&mut self, seconds: f64) {
        let Some(song) = self.song.clone() else {
            return;
        };
        let seconds = if seconds.is_finite() {
            seconds.clamp(0.0, song.duration)
        } else {
            0.0
        };
        for track in &mut self.tracks {
            track.reset();
            track.active = track.sound_at(seconds);
        }
        self.master.reset();
        if let Some(lanes) = &mut self.lanes {
            lanes.reset();
        }
        let index = song.events.partition_point(|e| e.time < seconds);
        for event in &song.events[..index] {
            if !event.is_note() {
                self.dispatch(event.track as usize, event.status, event.data1, event.data2);
            }
        }
        self.next_event = index;
        self.next_click = song.clicks.partition_point(|c| c.0 < seconds);
        self.position = seconds;
        self.click_left = 0.0;
        self.count_in = None;
    }

    fn dispatch(&mut self, track: usize, status: u8, data1: u8, data2: u8) {
        let Some(bus) = self.tracks.get_mut(track) else {
            return;
        };
        let is_note = matches!(status & 0xf0, 0x80 | 0x90);
        if let Some(drums) = &mut bus.drums
            && status & 0x0f == PERCUSSION_CHANNEL
        {
            drums.dispatch(status, data1, data2);
            if is_note {
                return;
            }
        }
        bus.synth.midi(
            (status & 0x0f) as i32,
            (status & 0xf0) as i32,
            data1 as i32,
            data2 as i32,
        );
    }

    fn any_solo(&self) -> bool {
        self.tracks.iter().any(|t| t.mix.solo)
            || self.lanes.as_ref().is_some_and(LaneMixer::any_solo)
            || self.monitor.as_ref().is_some_and(Monitor::is_solo)
    }

    /// Renders `left.len()` frames (any length) into the buffers.
    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.master.begin_render(left.len());
        if let Some(monitor) = &mut self.monitor {
            monitor.begin_render(left.len());
        }
        for track in &mut self.tracks {
            for sound in &mut track.sounds {
                sound.begin_render(left.len());
            }
        }
        let mut done = 0;
        while done < left.len() {
            let mut n = (left.len() - done).min(BLOCK);
            if let Some(at) = self.pending_start {
                if self.frames_rendered >= at {
                    self.play();
                } else {
                    // A block ends where the start is, so the song starts on that frame.
                    n = n.min((at - self.frames_rendered) as usize);
                }
            }
            self.render_block(&mut left[done..done + n], &mut right[done..done + n]);
            self.frames_rendered += n as u64;
            done += n;
        }
    }

    fn render_block(&mut self, out_l: &mut [f32], out_r: &mut [f32]) {
        let n = out_l.len();
        let step = n as f64 / self.sample_rate as f64 * self.rate;
        let block_start = self.position;
        if let Some(count_in) = self.count_in.as_mut() {
            if count_in.until_next <= 0.0 && count_in.clicks_left > 0 {
                self.click_accent = count_in.clicks_left == count_in.total;
                count_in.clicks_left -= 1;
                count_in.until_next += count_in.beat;
                self.click_left = self.click_sound.seconds();
                self.click_time = 0.0;
                self.click_forced = Some(1.0);
            }
            count_in.until_next -= n as f64 / self.sample_rate as f64;
            if count_in.clicks_left == 0 && count_in.until_next <= 0.0 {
                self.count_in = None;
                self.playing = true;
            }
        }
        if self.playing
            && let Some(song) = self.song.clone()
        {
            let block_end = self.position + step;
            while let Some(event) = song.events.get(self.next_event) {
                if event.time >= block_end {
                    break;
                }
                self.dispatch(event.track as usize, event.status, event.data1, event.data2);
                self.next_event += 1;
            }
            if let Some(&(time, accent)) = song.clicks.get(self.next_click)
                && time < block_end
            {
                self.next_click += 1;
                self.click_left = self.click_sound.seconds();
                self.click_time = 0.0;
                self.click_accent = accent;
                self.click_forced = None;
            }
        }

        out_l.fill(0.0);
        out_r.fill(0.0);
        let solo = self.any_solo();
        let fade_len = self.sound_fade;
        for bus in &mut self.tracks {
            if self.playing {
                let wanted = bus.sound_at(block_start);
                if wanted != bus.active {
                    bus.sounds[wanted].reset();
                    bus.fading = Some((bus.active, 0));
                    bus.active = wanted;
                }
            }
            match &mut bus.drums {
                Some(drums) => drums.render((&mut bus.left[..n], &mut bus.right[..n])),
                None => bus.synth.render(&mut bus.left[..n], &mut bus.right[..n]),
            }
            bus.process_chain(n, fade_len);
            if let Some(eq) = &mut bus.eq {
                eq.process(&mut bus.left[..n], &mut bus.right[..n]);
            }
            let auto = &bus.automation;
            let volume = auto.volume.value_at(block_start).unwrap_or(bus.mix.volume);
            let pan = auto.pan.value_at(block_start).unwrap_or(bus.mix.pan);
            let muted = auto
                .mute
                .step_at(block_start)
                .map_or(bus.mix.mute, |m| m >= 0.5);
            let audible = !muted && (!solo || bus.mix.solo);
            let gain = if audible {
                volume.clamp(0.0, 1.0) * db_to_gain(bus.mix.trim_db)
            } else {
                0.0
            };
            let target = pan_gains(gain, pan);
            let peak = mix_into(
                (&bus.left[..n], &bus.right[..n]),
                (&mut *out_l, &mut *out_r),
                bus.gains.unwrap_or(target),
                target,
            );
            bus.gains = Some(target);
            bus.peak = bus.peak.max(peak);
        }

        if let Some(lanes) = &mut self.lanes {
            let others_solo = self.tracks.iter().any(|t| t.mix.solo)
                || self.monitor.as_ref().is_some_and(Monitor::is_solo);
            lanes.render(
                block_start,
                self.rate,
                self.playing,
                true,
                others_solo,
                (&mut *out_l, &mut *out_r),
            );
        }

        if let Some(monitor) = &mut self.monitor {
            let audible = !solo || monitor.is_solo();
            monitor.render(audible, (&mut *out_l, &mut *out_r));
        }

        if let Some(preview) = self.preview.as_mut() {
            let [pl, pr] = &mut self.preview_buf;
            preview.render(&mut pl[..n], &mut pr[..n]);
            for i in 0..n {
                out_l[i] += pl[i];
                out_r[i] += pr[i];
            }
        }

        let click_volume = self.click_forced.unwrap_or(self.metronome_volume);
        if self.click_left > 0.0 && click_volume > 0.0 {
            let dt = 1.0 / self.sample_rate as f64;
            for i in 0..n {
                if self.click_left <= 0.0 {
                    break;
                }
                let s = self.click_sound.sample(self.click_accent, self.click_time) * click_volume;
                out_l[i] += s;
                out_r[i] += s;
                self.click_time += dt;
                self.click_left -= dt;
            }
        }

        self.master.process(out_l, out_r);
        let target = pan_gains(self.master_volume, self.master_pan);
        let [ml, mr] = &mut self.master_buf;
        ml[..n].copy_from_slice(out_l);
        mr[..n].copy_from_slice(out_r);
        out_l.fill(0.0);
        out_r.fill(0.0);
        mix_into(
            (&ml[..n], &mr[..n]),
            (&mut *out_l, &mut *out_r),
            self.master_gains,
            target,
        );
        self.master_gains = target;
        if let Some(sample) = self.sample_preview.as_mut() {
            let gain = self.sample_preview_gain;
            let end = sample.audio.frames();
            for i in 0..n.min(end.saturating_sub(sample.pos)) {
                out_l[i] += sample.audio.left[sample.pos + i] * gain;
                out_r[i] += sample.audio.right[sample.pos + i] * gain;
            }
            sample.pos += n;
            if sample.pos >= end {
                self.sample_preview = None;
            }
        }
        let mut peak = self.master_peak;
        for (a, b) in out_l.iter_mut().zip(out_r.iter_mut()) {
            *a = a.clamp(-1.0, 1.0);
            *b = b.clamp(-1.0, 1.0);
            peak = peak.max(a.abs()).max(b.abs());
        }
        self.master_peak = peak;

        if self.playing {
            self.position += step;
            if let Some((start, end)) = self.loop_range
                && self.position >= end
            {
                self.seek(start);
                self.loops = self.loops.saturating_add(1);
                // Back at the start, exactly: a bar of clicks before the loop plays again.
                if let Some((beats, beat)) = self.loop_count_in {
                    self.start_count_in(beats.min(32), beat / self.rate);
                }
            } else if self.position >= self.duration().max(self.lanes_end()) + TAIL_SECONDS {
                self.playing = false;
                self.position = self.duration();
            }
        }
    }

    /// Switches every effect chain off (after a block panicked), so the song
    /// can go on dry instead of the whole engine going silent for good.
    pub fn quarantine(&mut self) {
        for bus in &mut self.tracks {
            for sound in &mut bus.sounds {
                sound.bypass();
            }
        }
        self.master.bypass();
        if let Some(monitor) = &mut self.monitor {
            monitor.bypass();
        }
    }

    /// [`Engine::render`] for the audio callback: a panic inside (a broken
    /// effect, an unexpected capture) is caught instead of killing the audio
    /// thread. The buffer is silent, playback stops and every chain is
    /// bypassed. Returns false when that happened.
    pub fn render_guarded(&mut self, left: &mut [f32], right: &mut [f32]) -> bool {
        let rendered = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            // A crash report of a panic in here must not wait for the network (the panic is survived).
            crate::crash_reports::recoverable(|| self.render(left, right));
        }));
        if rendered.is_ok() {
            return true;
        }
        self.quarantine();
        self.playing = false;
        left.fill(0.0);
        right.fill(0.0);
        false
    }

    /// Peak levels since the last call (then resets them).
    pub fn take_meters(&mut self) -> Meters {
        let tracks = self
            .tracks
            .iter_mut()
            .map(|t| std::mem::take(&mut t.peak))
            .collect();
        let drums = self
            .tracks
            .iter_mut()
            .map(|t| {
                t.drums.as_mut().map_or_else(Vec::new, |d| {
                    d.elements
                        .iter_mut()
                        .map(|e| std::mem::take(&mut e.peak))
                        .collect()
                })
            })
            .collect();
        let reduction = Reduction {
            tracks: self
                .tracks
                .iter_mut()
                .map(|t| {
                    let active = t.active.min(t.sounds.len().saturating_sub(1));
                    t.sounds
                        .get_mut(active)
                        .map_or_else(Vec::new, |s| s.take_reduction().to_vec())
                })
                .collect(),
            master: self.master.take_reduction()[..MAX_MASTER_EFFECTS].to_vec(),
            monitor: self
                .monitor
                .as_mut()
                .map_or_else(Vec::new, |m| m.take_reduction().to_vec()),
        };
        Meters {
            tracks,
            master: std::mem::take(&mut self.master_peak),
            drums,
            reduction,
            lanes: self
                .lanes
                .as_mut()
                .map_or_else(Vec::new, LaneMixer::take_peaks),
            monitor: self
                .monitor
                .as_mut()
                .map_or(0.0, |m| std::mem::take(&mut m.peak)),
            monitor_input: self.monitor.as_mut().map_or(0.0, Monitor::take_input_peak),
        }
    }

    pub fn chain_problems(
        &self,
        track: Option<usize>,
        sound: usize,
    ) -> Vec<super::chain::BlockProblem> {
        match track {
            Some(i) => self
                .tracks
                .get(i)
                .and_then(|t| t.sounds.get(sound))
                .map(|s| s.current().problems.clone())
                .unwrap_or_default(),
            None => self.master.current().problems.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::audio::chain::Chain;
    use crate::audio::dsp::Effect;

    struct RenderProbe(Arc<AtomicUsize>);

    impl Effect for RenderProbe {
        fn begin_render(&mut self, frames: usize) {
            self.0.store(frames, Ordering::Relaxed);
        }

        fn process(&mut self, _left: &mut [f32], _right: &mut [f32]) {}

        fn reset(&mut self) {}
    }

    #[test]
    fn render_forwards_begin_render_to_monitor_chain() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let bytes =
            std::fs::read(root.join("node_modules/@coderline/alphatab/dist/soundfont/sonivox.sf3"))
                .unwrap();
        let font = Arc::new(crate::audio::parse_sound_font(&bytes).unwrap());
        let mut engine = Engine::new(font, 48_000.0);
        let seen = Arc::new(AtomicUsize::new(0));
        let chain = Chain::from_blocks(vec![Box::new(RenderProbe(seen.clone()))]);
        engine.set_monitor(Some(Monitor::new(chain, 48_000.0, BLOCK)));
        let (mut l, mut r) = ([0.0; 128], [0.0; 128]);
        engine.render(&mut l, &mut r);
        assert_eq!(seen.load(Ordering::Relaxed), 128);
    }
}
