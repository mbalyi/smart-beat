//! MIDI input (ADR 0006): pad controllers, keyboards, electronic drum kits and the app's own
//! on-screen pads, played on the armed MIDI lane and recorded with their place in the song.
//!
//! - A scan every 1.5 s (on the main thread, where CoreMIDI keeps its device list current)
//!   connects new ports and lets go of removed ones, and tells the app when the list changes.
//! - The driver's callback only stamps the time and hands the bytes to the router thread.
//! - The router applies the device's settings (channel filter, pad map, fixed velocity,
//!   controls), plays the note on the armed lane through the engine's lock-free queue, stamps
//!   it with the timeline position the player heard for the recorder, and reports activity,
//!   learned controls and control actions to the app.
//! - While a take is recorded, the router also sends what was recorded so far to the app
//!   (`midi://recorded`, at most every [`RECORDED_EVERY`]) so the lane can draw it live.

pub mod mapping;
pub mod message;

use std::collections::HashMap;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use crate::audio::lanes::TimelineClock;
use crate::audio::{ArmedLive, AudioState};
use crate::error::{CommandError, ErrorKind, OrCommandError};
use mapping::{DeviceSettings, DeviceStore, PadPreset, Routed, settings_for};
use message::MidiMessage;

/// The name the app's own pads and computer keyboard play under.
pub const ON_SCREEN: &str = "On-screen pads";
/// How often the device list is checked.
const SCAN_EVERY: Duration = Duration::from_millis(1_500);
/// The most messages one recording keeps.
const MAX_RECORDED: usize = 200_000;
/// The most messages one injection call carries.
const MAX_INJECT: usize = 256;
/// The most waiting messages played before the app is told about them.
const MAX_BATCH: usize = 64;
/// How often a knob, bend or pressure stream is shown to the app at most.
const ACTIVITY_EVERY: Duration = Duration::from_millis(30);
/// How often the notes recorded so far are sent to the app at most.
const RECORDED_EVERY: Duration = Duration::from_millis(30);
/// The event that carries the notes recorded so far.
const RECORDED_EVENT: &str = "midi://recorded";
/// How soon the router looks at the stream again when a take was starting or stopping.
const STREAM_RETRY: Duration = Duration::from_millis(2);

/// A message from a device, with when it arrived.
struct Incoming {
    device: Arc<str>,
    at: Instant,
    bytes: [u8; 8],
    len: usize,
}

/// A note or controller recorded with its place on the audio timeline.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedEvent {
    /// Timeline ms the player heard when it was played (the device's offset applied).
    pub ms: f64,
    pub status: u8,
    pub d1: u8,
    pub d2: u8,
}

struct Recording {
    latency_ms: f64,
    events: Vec<RecordedEvent>,
    /// How many of `events` were handed to the stream to the app.
    streamed: usize,
}

impl Recording {
    fn new(latency_ms: f64) -> Self {
        Self {
            latency_ms,
            events: Vec::new(),
            streamed: 0,
        }
    }
}

/// What the app hears while a take is recorded: the notes recorded since the last batch.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedBatch {
    pub events: Vec<RecordedEvent>,
}

/// Batches the recorded notes for the app: each one is sent once, in order, at most every
/// [`RECORDED_EVERY`] (the first one after a pause at once), and the rest when the take stops.
#[derive(Debug, Default)]
struct RecordStream {
    pending: Vec<RecordedEvent>,
    last_emit: Option<Instant>,
}

impl RecordStream {
    fn push(&mut self, events: &[RecordedEvent]) {
        self.pending.extend_from_slice(events);
    }

    /// How long until the waiting notes are due (none: nothing waits).
    fn wait(&self, now: Instant) -> Option<Duration> {
        if self.pending.is_empty() {
            return None;
        }
        let since = self
            .last_emit
            .map_or(RECORDED_EVERY, |last| now.duration_since(last));
        Some(RECORDED_EVERY.saturating_sub(since))
    }

    /// The waiting notes, once their time is up.
    fn take_due(&mut self, now: Instant) -> Option<RecordedBatch> {
        if !self.wait(now)?.is_zero() {
            return None;
        }
        self.flush(now)
    }

    /// Every waiting note, due or not (the take stopped).
    fn flush(&mut self, now: Instant) -> Option<RecordedBatch> {
        if self.pending.is_empty() {
            return None;
        }
        self.last_emit = Some(now);
        Some(RecordedBatch {
            events: std::mem::take(&mut self.pending),
        })
    }

    fn reset(&mut self) {
        *self = Self::default();
    }
}

/// What the app shows about a device.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub name: String,
    pub connected: bool,
    pub settings: DeviceSettings,
}

/// A note, controller or button seen on a device (the test light and learn).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub device: String,
    /// "note", "cc", "bend", "pressure", "program" or "transport".
    pub kind: &'static str,
    pub chan: u8,
    /// The note or controller number as sent (before the pad map).
    pub number: u8,
    pub value: i32,
    /// The note it plays after the pad map (notes only).
    pub plays: Option<u8>,
}

/// A mapped knob or button was used.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlEvent {
    pub action: mapping::ControlAction,
    pub value: Option<f32>,
    pub relative: bool,
}

#[derive(Default)]
struct Inner {
    settings: Vec<DeviceSettings>,
    /// Ports seen by the last scan.
    ports: Vec<String>,
    connections: HashMap<String, midir::MidiInputConnection<()>>,
    /// Port name → why it could not be opened.
    errors: HashMap<String, String>,
    recording: Option<Recording>,
    /// Notes held now, by lane (to release them when a device goes or the lane changes).
    held: HashMap<(u8, u8), String>,
}

/// MIDI input, managed by Tauri.
pub struct MidiState {
    inner: Arc<Mutex<Inner>>,
    /// Locked across taking a batch and sending it (never by the note path), so batches reach
    /// the app in order. Lock order: `stream`, then `inner`.
    stream: Arc<Mutex<RecordStream>>,
    tx: Sender<Incoming>,
    rx: Mutex<Option<Receiver<Incoming>>>,
    store: DeviceStore,
}

impl MidiState {
    pub fn new(dir: std::path::PathBuf) -> Self {
        let store = DeviceStore::new(&dir);
        let (tx, rx) = channel();
        Self {
            inner: Arc::new(Mutex::new(Inner {
                settings: store.load(),
                ..Default::default()
            })),
            stream: Arc::default(),
            tx,
            rx: Mutex::new(Some(rx)),
            store,
        }
    }

    /// Starts the router and the device scan (once, after the app is set up).
    pub fn start<R: Runtime>(&self, app: &AppHandle<R>) {
        let Some(rx) = self.rx.lock().unwrap().take() else {
            return;
        };
        let inner = self.inner.clone();
        let stream = self.stream.clone();
        let router_app = app.clone();
        std::thread::Builder::new()
            .name("midi-router".into())
            .spawn(move || route_loop(router_app, inner, stream, rx))
            .ok();
        let scan_app = app.clone();
        std::thread::Builder::new()
            .name("midi-scan".into())
            .spawn(move || {
                loop {
                    let app = scan_app.clone();
                    // CoreMIDI updates its port list for clients on a thread with a run loop.
                    if scan_app.run_on_main_thread(move || scan(&app)).is_err() {
                        break;
                    }
                    std::thread::sleep(SCAN_EVERY);
                }
            })
            .ok();
    }

    fn views(&self) -> Vec<DeviceView> {
        let inner = self.inner.lock().unwrap();
        let mut views: Vec<DeviceView> = inner
            .ports
            .iter()
            .map(|name| DeviceView {
                name: name.clone(),
                connected: inner.connections.contains_key(name),
                settings: settings_for(&inner.settings, name)
                    .cloned()
                    .unwrap_or_else(|| DeviceSettings::new(name)),
            })
            .collect();
        for s in &inner.settings {
            if !views.iter().any(|v| v.settings.name == s.name) {
                views.push(DeviceView {
                    name: s.name.clone(),
                    connected: false,
                    settings: s.clone(),
                });
            }
        }
        views
    }
}

/// Lists the ports, connects enabled new ones and lets go of the removed or disabled ones.
fn scan<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<MidiState>();
    let Ok(probe) = midir::MidiInput::new("Smart Beat scan") else {
        return;
    };
    let names: Vec<String> = probe
        .ports()
        .iter()
        .filter_map(|p| probe.port_name(p).ok())
        .collect();
    let mut changed = false;
    let mut released: Vec<String> = Vec::new();
    {
        let mut inner = state.inner.lock().unwrap();
        if inner.ports != names {
            inner.ports = names.clone();
            changed = true;
        }
        let gone: Vec<String> = inner
            .connections
            .keys()
            .filter(|name| {
                !names.contains(name)
                    || settings_for(&inner.settings, name).is_some_and(|s| !s.enabled)
            })
            .cloned()
            .collect();
        for name in gone {
            if let Some(connection) = inner.connections.remove(&name) {
                connection.close();
                released.push(name);
                changed = true;
            }
        }
        for name in &names {
            let enabled = settings_for(&inner.settings, name).is_none_or(|s| s.enabled);
            if !enabled || inner.connections.contains_key(name) {
                continue;
            }
            match connect(name, state.tx.clone()) {
                Ok(connection) => {
                    inner.errors.remove(name);
                    inner.connections.insert(name.clone(), connection);
                    changed = true;
                }
                Err(e) => {
                    if inner.errors.insert(name.clone(), e).is_none() {
                        changed = true;
                    }
                }
            }
        }
    }
    // A device that went away mid-note must not leave a note hanging.
    if !released.is_empty() {
        app.state::<AudioState>().midi_panic();
        state.inner.lock().unwrap().held.clear();
    }
    if changed {
        let _ = app.emit("midi://devices", state.views());
    }
}

fn connect(name: &str, tx: Sender<Incoming>) -> Result<midir::MidiInputConnection<()>, String> {
    let mut input = midir::MidiInput::new("Smart Beat").map_err(|e| e.to_string())?;
    // Transport buttons send MIDI Machine Control as system exclusive messages.
    input.ignore(midir::Ignore::TimeAndActiveSense);
    let port = input
        .ports()
        .into_iter()
        .find(|p| input.port_name(p).is_ok_and(|n| n == name))
        .ok_or("the device is gone")?;
    let device: Arc<str> = Arc::from(name);
    input
        .connect(
            &port,
            "Smart Beat input",
            move |_stamp, bytes, _| {
                // Keep the driver's thread quick and never let a panic reach it.
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let mut buf = [0u8; 8];
                    let len = bytes.len().min(8);
                    buf[..len].copy_from_slice(&bytes[..len]);
                    let _ = tx.send(Incoming {
                        device: device.clone(),
                        at: Instant::now(),
                        bytes: buf,
                        len,
                    });
                }));
            },
            (),
        )
        .map_err(|e| e.to_string())
}

/// Plays, records and reports what the devices send. Every message waiting is played first
/// (a chord's notes reach the engine together); the app hears about them afterwards, and
/// continuous controls and the notes recorded so far at most every [`ACTIVITY_EVERY`] and
/// [`RECORDED_EVERY`].
fn route_loop<R: Runtime>(
    app: AppHandle<R>,
    inner: Arc<Mutex<Inner>>,
    stream: Arc<Mutex<RecordStream>>,
    rx: Receiver<Incoming>,
) {
    let audio = app.state::<AudioState>();
    let clock = audio.timeline_clock();
    let mut gate = ActivityGate::default();
    let mut routed: Vec<Routing> = Vec::with_capacity(MAX_BATCH);
    // The stream was busy (a take starting or stopping): look again shortly.
    let mut missed = false;
    loop {
        let now = Instant::now();
        let stream_wait = if missed {
            Some(STREAM_RETRY)
        } else {
            try_stream(&stream).map_or(Some(STREAM_RETRY), |s| s.wait(now))
        };
        let wait = match (gate.wait(now), stream_wait) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        let first = match wait {
            Some(wait) => match rx.recv_timeout(wait) {
                Ok(incoming) => Some(incoming),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            },
            None => match rx.recv() {
                Ok(incoming) => Some(incoming),
                Err(_) => break,
            },
        };
        if let Some(first) = first {
            // Read once per batch: never the engine state's lock (see `AudioState::armed_live`).
            let armed = audio.armed_live();
            let batch = std::iter::once(first).chain(std::iter::from_fn(|| rx.try_recv().ok()));
            for incoming in batch.take(MAX_BATCH) {
                routed.extend(route_message(&incoming, &inner, armed.as_ref(), &clock));
            }
        }
        let now = Instant::now();
        for routing in routed.drain(..) {
            if let Some(control) = routing.control {
                let _ = app.emit("midi://control", control);
            }
            if let Some(activity) = gate.offer(routing.activity, now) {
                let _ = app.emit("midi://activity", activity);
            }
        }
        if let Some(activity) = gate.due(now) {
            let _ = app.emit("midi://activity", activity);
        }
        // The stream lock is held while sending so a batch from `midi_record_stop` cannot
        // overtake this one. The router never waits for it: notes come first.
        missed = match try_stream(&stream) {
            Some(mut stream) => {
                if let Some(batch) = stream_recorded(&inner, &mut stream, now) {
                    let _ = app.emit(RECORDED_EVENT, batch);
                }
                false
            }
            None => true,
        };
    }
}

/// The stream, unless a take is starting or stopping right now.
fn try_stream(stream: &Mutex<RecordStream>) -> Option<MutexGuard<'_, RecordStream>> {
    match stream.try_lock() {
        Ok(guard) => Some(guard),
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    }
}

/// Hands the notes recorded since the last call to the stream and returns the batch that is
/// due (none: not recording, nothing new, or sent less than [`RECORDED_EVERY`] ago).
fn stream_recorded(
    inner: &Mutex<Inner>,
    stream: &mut RecordStream,
    now: Instant,
) -> Option<RecordedBatch> {
    {
        let mut inner = inner.lock().unwrap();
        if let Some(rec) = &mut inner.recording {
            stream.push(&rec.events[rec.streamed..]);
            rec.streamed = rec.events.len();
        }
    }
    stream.take_due(now)
}

/// Ends the take: every recorded note, and the last batch for the app (what the stream had
/// not sent yet), so the stream and the result hold the same notes.
fn finish_recording(
    inner: &Mutex<Inner>,
    stream: &mut RecordStream,
    now: Instant,
) -> (Vec<RecordedEvent>, Option<RecordedBatch>) {
    let recording = inner.lock().unwrap().recording.take();
    let Some(rec) = recording else {
        stream.reset();
        return (Vec::new(), None);
    };
    stream.push(&rec.events[rec.streamed..]);
    let last = stream.flush(now);
    stream.reset();
    (rec.events, last)
}

/// What the app hears about one message (sent after the note is on its way to the engine).
struct Routing {
    activity: Activity,
    control: Option<ControlEvent>,
}

/// Settings of a device never set up (the defaults route every message as sent).
static UNKNOWN_DEVICE: LazyLock<DeviceSettings> = LazyLock::new(|| DeviceSettings::new(""));

/// Routes one message: applies the device's settings, pushes a note for the armed lane onto
/// its lock-free queue (the audio thread plays it at its next 64-frame block), then remembers
/// held notes and records it. Returns what to tell the app (bytes that are not MIDI: nothing).
fn route_message(
    incoming: &Incoming,
    inner: &Mutex<Inner>,
    armed: Option<&ArmedLive>,
    clock: &TimelineClock,
) -> Option<Routing> {
    let message = MidiMessage::decode(&incoming.bytes[..incoming.len])?;
    let (routed, offset_ms) = {
        let inner = inner.lock().unwrap();
        let settings = settings_for(&inner.settings, &incoming.device);
        let routed = if &*incoming.device == ON_SCREEN {
            Routed::Play(message)
        } else {
            settings.unwrap_or(&UNKNOWN_DEVICE).route(message)
        };
        (routed, settings.map_or(0.0, |s| s.offset_ms))
    };
    let mut control = None;
    match routed {
        Routed::Ignored => {}
        Routed::Action(action, value) => {
            control = Some(ControlEvent {
                action,
                value: value.map(|v| v.0),
                relative: value.is_some_and(|v| v.1),
            });
        }
        Routed::Play(played) => {
            if let Some(bytes) = played.bytes() {
                if let Some(armed) = armed {
                    let _ = armed.queue.push(bytes);
                }
                let mut inner = inner.lock().unwrap();
                track_held(&mut inner.held, played, armed.map(|a| &*a.lane));
                if let Some(rec) = &mut inner.recording
                    && rec.events.len() < MAX_RECORDED
                    && let Some(ms) = clock.timeline_ms(incoming.at, rec.latency_ms)
                {
                    rec.events.push(RecordedEvent {
                        ms: ms + offset_ms,
                        status: bytes[0],
                        d1: bytes[1],
                        d2: bytes[2],
                    });
                }
            }
        }
    }
    Some(Routing {
        activity: activity(&incoming.device, message, routed),
        control,
    })
}

/// Keeps a stream of knob, bend or pressure messages from flooding the app with activity:
/// notes, programs and transport always pass; a continuous control passes at most every
/// [`ACTIVITY_EVERY`], and the latest one held back is sent when that time is up.
#[derive(Default)]
struct ActivityGate {
    last: Option<Instant>,
    pending: Option<Activity>,
}

impl ActivityGate {
    fn continuous(activity: &Activity) -> bool {
        matches!(activity.kind, "cc" | "bend" | "pressure")
    }

    /// What to send now (none: held back, or replaced by a newer one).
    fn offer(&mut self, activity: Activity, now: Instant) -> Option<Activity> {
        if !Self::continuous(&activity) {
            return Some(activity);
        }
        if self
            .last
            .is_some_and(|last| now.duration_since(last) < ACTIVITY_EVERY)
        {
            self.pending = Some(activity);
            return None;
        }
        self.last = Some(now);
        self.pending = None;
        Some(activity)
    }

    /// The control held back, once its time is up.
    fn due(&mut self, now: Instant) -> Option<Activity> {
        let wait = self.wait(now)?;
        if !wait.is_zero() {
            return None;
        }
        self.last = Some(now);
        self.pending.take()
    }

    /// How long until the held-back control is due (none: nothing held back).
    fn wait(&self, now: Instant) -> Option<Duration> {
        self.pending.as_ref()?;
        let since = self
            .last
            .map_or(ACTIVITY_EVERY, |last| now.duration_since(last));
        Some(ACTIVITY_EVERY.saturating_sub(since))
    }
}

/// Remembers which notes sound, so they can be let go when a device disappears.
fn track_held(held: &mut HashMap<(u8, u8), String>, message: MidiMessage, lane: Option<&str>) {
    match (message, lane) {
        (MidiMessage::NoteOn { chan, key, .. }, Some(lane)) => {
            held.insert((chan, key), lane.to_string());
        }
        (MidiMessage::NoteOff { chan, key }, _) => {
            held.remove(&(chan, key));
        }
        _ => {}
    }
}

fn activity(device: &str, message: MidiMessage, routed: Routed) -> Activity {
    let plays = match routed {
        Routed::Play(MidiMessage::NoteOn { key, .. }) => Some(key),
        _ => None,
    };
    let (kind, chan, number, value) = match message {
        MidiMessage::NoteOn { chan, key, vel } => ("note", chan, key, vel as i32),
        MidiMessage::NoteOff { chan, key } => ("noteOff", chan, key, 0),
        MidiMessage::Cc { chan, cc, value } => ("cc", chan, cc, value as i32),
        MidiMessage::Bend { chan, value } => ("bend", chan, 0, value as i32),
        MidiMessage::Pressure { chan, value } => ("pressure", chan, 0, value as i32),
        MidiMessage::PolyPressure { chan, key, value } => ("pressure", chan, key, value as i32),
        MidiMessage::Program { chan, program } => ("program", chan, program, 0),
        MidiMessage::Transport(_) => ("transport", 0, 0, 0),
    };
    Activity {
        device: device.to_string(),
        kind,
        chan,
        number,
        value,
        plays,
    }
}

#[track_caller]
fn midi_error(message: impl Into<String>) -> CommandError {
    CommandError::new(ErrorKind::InvalidSettings, message.into())
}

/// The MIDI devices: connected ones and remembered ones.
#[tauri::command]
pub fn midi_devices(state: State<'_, MidiState>) -> Vec<DeviceView> {
    state.views()
}

/// Saves a device's settings (alias, offset, channel, pad map, controls, on or off).
#[tauri::command]
pub fn midi_device_update<R: Runtime>(
    settings: DeviceSettings,
    app: AppHandle<R>,
    state: State<'_, MidiState>,
) -> Result<Vec<DeviceView>, CommandError> {
    settings.validate().or_kind(ErrorKind::InvalidSettings)?;
    let all = {
        let mut inner = state.inner.lock().unwrap();
        if let Some(existing) = inner.settings.iter_mut().find(|d| d.name == settings.name) {
            *existing = settings.clone();
        } else if inner.settings.len() < mapping::MAX_DEVICES {
            inner.settings.push(settings.clone());
        } else {
            return Err(midi_error("Too many MIDI devices are remembered"));
        }
        if !settings.enabled
            && let Some(connection) = inner.connections.remove(&settings.name)
        {
            connection.close();
        }
        inner.settings.clone()
    };
    state.store.save(&all).or_kind(ErrorKind::InvalidSettings)?;
    let views = state.views();
    let _ = app.emit("midi://devices", views.clone());
    Ok(views)
}

/// Forgets a device's settings.
#[tauri::command]
pub fn midi_device_forget(
    name: String,
    state: State<'_, MidiState>,
) -> Result<Vec<DeviceView>, CommandError> {
    let all = {
        let mut inner = state.inner.lock().unwrap();
        inner.settings.retain(|d| d.name != name);
        inner.settings.clone()
    };
    state.store.save(&all).or_kind(ErrorKind::InvalidSettings)?;
    Ok(state.views())
}

/// A ready-made pad map for pads that send notes from `first` on.
#[tauri::command]
pub fn midi_pad_preset(preset: PadPreset, first: u8, count: usize) -> Vec<mapping::PadRoute> {
    mapping::preset_pads(preset, first.min(127), count.min(mapping::MAX_PAD_MAP))
}

/// Starts recording what is played on the armed lane. `latency_ms` is the output's delay: a
/// note is placed where the player heard the song when they played it.
#[tauri::command]
pub fn midi_record_start(latency_ms: f64, state: State<'_, MidiState>) -> Result<(), CommandError> {
    if !latency_ms.is_finite() || !(0.0..=1_000.0).contains(&latency_ms) {
        return Err(midi_error("Invalid output latency"));
    }
    // A take started over drops what the stream still held of the one before.
    let mut stream = state.stream.lock().unwrap();
    stream.reset();
    state.inner.lock().unwrap().recording = Some(Recording::new(latency_ms));
    Ok(())
}

/// Stops recording and hands over what was played, in timeline ms. The notes the app was not
/// sent yet go out first as the last `midi://recorded` batch.
#[tauri::command]
pub fn midi_record_stop<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, MidiState>,
) -> Vec<RecordedEvent> {
    let mut stream = state.stream.lock().unwrap();
    let (events, last) = finish_recording(&state.inner, &mut stream, Instant::now());
    if let Some(batch) = last {
        let _ = app.emit(RECORDED_EVENT, batch);
    }
    events
}

/// Plays the app's own pads or computer keyboard like a device (heard and recorded).
#[tauri::command]
pub fn midi_inject(
    messages: Vec<[u8; 3]>,
    state: State<'_, MidiState>,
) -> Result<(), CommandError> {
    if messages.len() > MAX_INJECT {
        return Err(midi_error("Too many MIDI messages"));
    }
    let at = Instant::now();
    for m in messages {
        if m[0] < 0x80 || m[0] >= 0xf0 || m[1] > 127 || m[2] > 127 {
            return Err(midi_error("Invalid MIDI message"));
        }
        let mut bytes = [0u8; 8];
        bytes[..3].copy_from_slice(&m);
        let _ = state.tx.send(Incoming {
            device: Arc::from(ON_SCREEN),
            at,
            bytes,
            len: 3,
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn held_notes_follow_note_on_and_off() {
        let mut held = HashMap::new();
        track_held(
            &mut held,
            MidiMessage::NoteOn {
                chan: 9,
                key: 36,
                vel: 1,
            },
            Some("lane"),
        );
        assert_eq!(held.len(), 1);
        track_held(&mut held, MidiMessage::NoteOff { chan: 9, key: 36 }, None);
        assert!(held.is_empty());
    }

    fn incoming(device: &str, bytes: &[u8]) -> Incoming {
        let mut buf = [0u8; 8];
        buf[..bytes.len()].copy_from_slice(bytes);
        Incoming {
            device: Arc::from(device),
            at: Instant::now(),
            bytes: buf,
            len: bytes.len(),
        }
    }

    fn armed() -> ArmedLive {
        ArmedLive {
            lane: Arc::from("lane-1"),
            queue: crate::audio::lanes::midi::live_queue(),
        }
    }

    #[test]
    fn a_device_note_is_on_the_armed_lane_queue_when_routing_returns() {
        let inner = Mutex::new(Inner::default());
        let armed = armed();
        let routing = route_message(
            &incoming("Pads", &[0x99, 36, 100]),
            &inner,
            Some(&armed),
            &TimelineClock::default(),
        )
        .expect("a note on is MIDI");
        // The note is already queued for the audio thread; the app is told only afterwards,
        // from what routing returned.
        assert_eq!(armed.queue.pop(), Some([0x99, 36, 100]));
        assert!(armed.queue.is_empty());
        assert_eq!(
            (routing.activity.kind, routing.activity.plays),
            ("note", Some(36))
        );
        assert!(routing.control.is_none());
        assert_eq!(
            inner.lock().unwrap().held.get(&(9, 36)).map(String::as_str),
            Some("lane-1")
        );
    }

    #[test]
    fn routing_applies_the_pad_map_and_records_the_played_note() {
        let mut settings = DeviceSettings::new("Pads");
        settings.pads = vec![mapping::PadRoute { from: 37, to: 38 }];
        settings.offset_ms = -5.0;
        let inner = Mutex::new(Inner {
            settings: vec![settings],
            recording: Some(Recording::new(0.0)),
            ..Default::default()
        });
        let clock = TimelineClock::default();
        clock.mark(Some((2.0, 1.0)));
        let armed = armed();
        route_message(
            &incoming("Pads", &[0x99, 37, 90]),
            &inner,
            Some(&armed),
            &clock,
        );
        assert_eq!(armed.queue.pop(), Some([0x99, 38, 90]));
        let inner = inner.lock().unwrap();
        let events = &inner.recording.as_ref().unwrap().events;
        assert_eq!(events.len(), 1);
        assert_eq!((events[0].d1, events[0].d2), (38, 90));
        assert!(
            (events[0].ms - (2_000.0 - 5.0)).abs() < 50.0,
            "{}",
            events[0].ms
        );
    }

    #[test]
    fn without_an_armed_lane_a_note_is_only_reported() {
        let inner = Mutex::new(Inner::default());
        let routing = route_message(
            &incoming("Keys", &[0x90, 60, 64]),
            &inner,
            None,
            &TimelineClock::default(),
        )
        .unwrap();
        assert_eq!(routing.activity.kind, "note");
        assert!(inner.lock().unwrap().held.is_empty());
        assert!(
            route_message(
                &incoming("Keys", &[0x12]),
                &inner,
                None,
                &TimelineClock::default()
            )
            .is_none()
        );
    }

    #[test]
    fn routing_one_note_takes_microseconds() {
        let mut settings = DeviceSettings::new("Pads");
        settings.pads = mapping::preset_pads(PadPreset::GmKit, 36, 16);
        let inner = Mutex::new(Inner {
            settings: vec![settings],
            ..Default::default()
        });
        let armed = armed();
        let clock = TimelineClock::default();
        let message = incoming("Pads", &[0x99, 36, 100]);
        let runs = 2_000;
        let started = Instant::now();
        for _ in 0..runs {
            route_message(&message, &inner, Some(&armed), &clock);
            armed.queue.pop();
        }
        let each = started.elapsed() / runs;
        // Typically about a microsecond (debug build); a millisecond would be audible.
        assert!(each < Duration::from_millis(1), "{each:?} per note");
    }

    fn recorded(ms: f64, d1: u8) -> RecordedEvent {
        RecordedEvent {
            ms,
            status: 0x99,
            d1,
            d2: 100,
        }
    }

    fn recording_inner() -> Mutex<Inner> {
        Mutex::new(Inner {
            recording: Some(Recording::new(0.0)),
            ..Default::default()
        })
    }

    #[test]
    fn recorded_notes_are_sent_at_most_every_30_ms() {
        let mut stream = RecordStream::default();
        let t0 = Instant::now();
        assert_eq!(stream.wait(t0), None);
        assert_eq!(stream.take_due(t0), None);
        // The first note after a pause goes out at once.
        stream.push(&[recorded(0.0, 36)]);
        assert_eq!(stream.wait(t0), Some(Duration::ZERO));
        assert_eq!(
            stream.take_due(t0).map(|b| b.events),
            Some(vec![recorded(0.0, 36)])
        );
        // The next ones wait until 30 ms have passed, then go out together, in order.
        stream.push(&[recorded(5.0, 38)]);
        stream.push(&[recorded(9.0, 42), recorded(12.0, 36)]);
        let five = t0 + Duration::from_millis(5);
        assert_eq!(
            stream.wait(five),
            Some(RECORDED_EVERY - Duration::from_millis(5))
        );
        assert_eq!(stream.take_due(five), None);
        assert_eq!(
            stream.take_due(t0 + RECORDED_EVERY).map(|b| b.events),
            Some(vec![
                recorded(5.0, 38),
                recorded(9.0, 42),
                recorded(12.0, 36)
            ])
        );
        assert_eq!(stream.wait(t0 + RECORDED_EVERY), None);
        // Stopping sends what waits even when it is not due yet.
        stream.push(&[recorded(20.0, 38)]);
        assert_eq!(stream.take_due(t0 + RECORDED_EVERY), None);
        assert_eq!(
            stream.flush(t0 + RECORDED_EVERY).map(|b| b.events),
            Some(vec![recorded(20.0, 38)])
        );
        assert_eq!(stream.flush(t0 + RECORDED_EVERY), None);
    }

    #[test]
    fn a_recorded_note_is_on_the_lane_queue_before_it_is_streamed() {
        let inner = recording_inner();
        let armed = armed();
        let clock = TimelineClock::default();
        clock.mark(Some((1.0, 1.0)));
        route_message(
            &incoming("Pads", &[0x99, 36, 100]),
            &inner,
            Some(&armed),
            &clock,
        );
        // Routing only queues and records the note; nothing is handed to the stream yet.
        assert_eq!(armed.queue.pop(), Some([0x99, 36, 100]));
        let recorded_so_far = {
            let inner = inner.lock().unwrap();
            let rec = inner.recording.as_ref().unwrap();
            assert_eq!(rec.streamed, 0);
            rec.events.clone()
        };
        assert_eq!(recorded_so_far.len(), 1);
        let mut stream = RecordStream::default();
        let batch = stream_recorded(&inner, &mut stream, Instant::now()).expect("due at once");
        // The batch carries the very event the stop returns (same ms, device offset applied).
        assert_eq!(batch.events, recorded_so_far);
        let (events, last) = finish_recording(&inner, &mut stream, Instant::now());
        assert_eq!(events, recorded_so_far);
        assert_eq!(last, None);
    }

    #[test]
    fn every_recorded_note_is_streamed_once_and_the_rest_when_the_take_stops() {
        let inner = recording_inner();
        let armed = armed();
        let clock = TimelineClock::default();
        clock.mark(Some((0.0, 1.0)));
        let mut stream = RecordStream::default();
        let mut sent: Vec<RecordedEvent> = Vec::new();
        let t0 = Instant::now();
        for (i, at_ms) in [0u64, 1, 2, 10, 31, 32, 33, 70, 71].into_iter().enumerate() {
            let key = 36 + i as u8;
            route_message(
                &incoming("Pads", &[0x99, key, 100]),
                &inner,
                Some(&armed),
                &clock,
            );
            let now = t0 + Duration::from_millis(at_ms);
            if let Some(batch) = stream_recorded(&inner, &mut stream, now) {
                sent.extend(batch.events);
            }
        }
        // Some notes were still waiting for their 30 ms when the take stopped.
        assert!(sent.len() < 9, "{} sent before the stop", sent.len());
        let (events, last) = finish_recording(&inner, &mut stream, t0 + Duration::from_millis(72));
        sent.extend(last.expect("the rest goes out on stop").events);
        assert_eq!(events.len(), 9);
        assert_eq!(sent, events, "each note once, in order");
        // Nothing is left over for the next take.
        assert!(inner.lock().unwrap().recording.is_none());
        assert_eq!(stream.wait(t0), None);
        assert_eq!(
            finish_recording(&inner, &mut stream, t0),
            (Vec::new(), None)
        );
    }

    fn knob(value: i32) -> Activity {
        Activity {
            device: "Pads".into(),
            kind: "cc",
            chan: 0,
            number: 1,
            value,
            plays: None,
        }
    }

    #[test]
    fn knob_streams_are_coalesced_but_notes_always_pass() {
        let mut gate = ActivityGate::default();
        let t0 = Instant::now();
        assert_eq!(gate.offer(knob(1), t0).map(|a| a.value), Some(1));
        assert!(gate.offer(knob(2), t0).is_none());
        assert!(gate.offer(knob(3), t0 + Duration::from_millis(5)).is_none());
        let note = Activity {
            kind: "note",
            ..knob(100)
        };
        assert_eq!(gate.offer(note, t0).map(|a| a.kind), Some("note"));
        // The latest held-back value is sent once its time is up.
        assert_eq!(gate.wait(t0), Some(ACTIVITY_EVERY));
        assert!(gate.due(t0 + Duration::from_millis(10)).is_none());
        assert_eq!(gate.due(t0 + ACTIVITY_EVERY).map(|a| a.value), Some(3));
        assert_eq!(gate.wait(t0 + ACTIVITY_EVERY), None);
    }

    #[test]
    fn activity_reports_the_sent_and_the_played_note() {
        let a = activity(
            "Pads",
            MidiMessage::NoteOn {
                chan: 9,
                key: 37,
                vel: 90,
            },
            Routed::Play(MidiMessage::NoteOn {
                chan: 9,
                key: 38,
                vel: 90,
            }),
        );
        assert_eq!(
            (a.kind, a.number, a.plays, a.value),
            ("note", 37, Some(38), 90)
        );
    }
}
