//! Stem separation in the app (issue #186): the library of separated songs, the commands the
//! page calls, and the optional neural model download. The signal processing itself lives in
//! [`crate::separation`].
//!
//! A job reads the file, looks the song up in the [`StemStore`] (same file and options: the
//! saved stems come back at once), decodes, separates segment by segment while a
//! [`wav::WavSink`] writes 16-bit stereo WAV files, and moves the finished folder into the
//! store. The page plays the stems itself; [`mix::render`] makes the slowed-down version.
//!
//! The store is a cache. A song is kept for good by saving it as one `.sbstems` file
//! ([`bundle`]); opening such a file puts the song back into the cache, pinned so it is never
//! evicted.

pub mod bundle;
pub mod cloud;
pub mod codec;
pub mod export;
pub mod mix;
pub mod model_files;
pub mod models;
pub mod store;
pub mod tempo;
pub mod umx_model;
pub mod wav;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

pub use store::StemStore;

use crate::audio::backing::{self, DecodedAudio};
use crate::error::{CommandError, ErrorKind, OrCommandError};
use crate::separation::{self, Options, StemKind, onnx, pipeline::Report, stereo, umx};

/// Which separation runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StemEngine {
    /// Signal processing, built in.
    Fast,
    /// The downloaded Open-Unmix model.
    Neural,
    /// The downloaded SCNet Small model (ONNX, run by tract).
    Scnet,
    /// The downloaded SCNet XL model.
    #[serde(rename = "scnet-xl")]
    ScnetXl,
    /// The downloaded HTDemucs model.
    Htdemucs,
    /// The downloaded HTDemucs 6-source model: drums, bass, vocals, guitar, piano and the rest.
    #[serde(rename = "htdemucs-6s")]
    Htdemucs6s,
}

impl StemEngine {
    /// The downloaded ONNX model this engine runs, if it is one of those.
    pub fn onnx_model(self) -> Option<models::ModelId> {
        match self {
            Self::Scnet => Some(models::ModelId::Scnet),
            Self::ScnetXl => Some(models::ModelId::ScnetXl),
            Self::Htdemucs => Some(models::ModelId::Htdemucs),
            Self::Htdemucs6s => Some(models::ModelId::Htdemucs6s),
            Self::Fast | Self::Neural => None,
        }
    }

    /// A neural engine: it needs a downloaded model and makes a fixed set of stems.
    pub fn is_neural(self) -> bool {
        self != Self::Fast
    }

    /// The stems a neural engine makes besides "other" (which every engine makes). The four-part
    /// engines are unchanged; only the 6-source one adds guitar and piano.
    pub fn neural_kinds(self) -> &'static [StemKind] {
        match self {
            Self::Htdemucs6s => &[
                StemKind::Drums,
                StemKind::Bass,
                StemKind::Vocals,
                StemKind::Guitar,
                StemKind::Piano,
            ],
            _ => &[StemKind::Drums, StemKind::Bass, StemKind::Vocals],
        }
    }
}

/// Mirrored by `SeparateRequest` in `src/lib/tauri.ts`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeparateRequest {
    pub path: String,
    /// The stems the user wants of their own; "other" is always made. Ignored by the neural
    /// engines, which make a fixed set (drums, bass, vocals and other; the 6-source engine also
    /// guitar and piano).
    pub kinds: Vec<StemKind>,
    pub engine: StemEngine,
    #[serde(default)]
    pub strong_drums: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StemInfo {
    pub kind: StemKind,
    pub bytes: u64,
}

/// A separated song as saved in `meta.json` and listed on the page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StemSong {
    pub id: String,
    pub name: String,
    pub duration_seconds: f64,
    pub sample_rate: u32,
    pub engine: StemEngine,
    pub strong_drums: bool,
    pub stems: Vec<StemInfo>,
    pub mono: bool,
    pub skipped: Vec<StemKind>,
    pub panned_share: f32,
    pub bytes: u64,
    pub created_at_ms: u64,
    /// Never evicted from the cache: the song was saved to a file or opened from one.
    /// (`default` on this and the next fields: `meta.json` files of older versions lack them.)
    #[serde(default)]
    pub pinned: bool,
    /// When the song was last opened, in ms since the epoch.
    #[serde(default)]
    pub last_opened: Option<u64>,
    /// The `.sbstems` file the song was last saved to or opened from.
    #[serde(default)]
    pub saved_path: Option<String>,
    /// The original audio can be put into a saved file: the audio file the song was separated
    /// from can still be read, or it is embedded in the `.sbstems` file of the song. On disk
    /// this is only the second part; the store works out the first when it reads the song.
    #[serde(default)]
    pub has_original: bool,
    /// The detected tempo, kept so the page does not wait for the analysis twice.
    #[serde(default)]
    pub tempo: Option<tempo::StoredTempo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StemCacheInfo {
    pub bytes: u64,
    pub count: u32,
    pub limit_bytes: u64,
}

/// Mirrored by `StemMixRequest` in `src/lib/tauri.ts`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixRequest {
    /// Volume 0 to 1 per stem, mute and solo already applied. A stem without an entry is silent.
    pub gains: BTreeMap<StemKind, f32>,
    /// 0.5 to 1.
    pub speed: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    Reading,
    Separating,
    Saving,
    Done,
}

#[derive(Clone, Copy, Serialize)]
struct Progress {
    stage: &'static str,
    fraction: f32,
}

#[track_caller]
fn error(message: impl Into<String>) -> CommandError {
    CommandError::new(ErrorKind::Audio, message)
}

/// The stop switches of the running separation, of the running save or open of a `.sbstems`
/// file and of the running export of audio files. A new job stops the old one of its own kind;
/// [`StemsRun::cancel`] stops them all.
#[derive(Default)]
pub struct StemsRun {
    job: Mutex<Option<Arc<AtomicBool>>>,
    bundle: Mutex<Option<Arc<AtomicBool>>>,
    export: Mutex<Option<Arc<AtomicBool>>>,
    tempo: Mutex<Option<Arc<AtomicBool>>>,
}

type Slot = Mutex<Option<Arc<AtomicBool>>>;

fn start_in(slot: &Slot) -> Arc<AtomicBool> {
    let stop = Arc::new(AtomicBool::new(false));
    let mut slot = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(old) = slot.replace(stop.clone()) {
        old.store(true, Ordering::Relaxed);
    }
    stop
}

fn finish_in(slot: &Slot, stop: &Arc<AtomicBool>) {
    let mut slot = slot.lock().unwrap_or_else(|e| e.into_inner());
    if slot
        .as_ref()
        .is_some_and(|current| Arc::ptr_eq(current, stop))
    {
        *slot = None;
    }
}

impl StemsRun {
    fn start(&self) -> Arc<AtomicBool> {
        start_in(&self.job)
    }
    fn finish(&self, stop: &Arc<AtomicBool>) {
        finish_in(&self.job, stop);
    }
    /// A save or open of a `.sbstems` file. It does not stop a separation.
    pub fn start_bundle(&self) -> Arc<AtomicBool> {
        start_in(&self.bundle)
    }
    pub fn finish_bundle(&self, stop: &Arc<AtomicBool>) {
        finish_in(&self.bundle, stop);
    }
    /// An export of the stems as audio files. It does not stop a separation.
    pub fn start_export(&self) -> Arc<AtomicBool> {
        start_in(&self.export)
    }
    pub fn finish_export(&self, stop: &Arc<AtomicBool>) {
        finish_in(&self.export, stop);
    }
    /// A separation is running (its model file may be open).
    pub fn separating(&self) -> bool {
        self.job.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }
    /// A tempo analysis. It does not stop a separation either.
    pub fn start_tempo(&self) -> Arc<AtomicBool> {
        start_in(&self.tempo)
    }
    pub fn finish_tempo(&self, stop: &Arc<AtomicBool>) {
        finish_in(&self.tempo, stop);
    }
    pub fn cancel(&self) {
        for slot in [&self.job, &self.bundle, &self.export, &self.tempo] {
            if let Some(stop) = slot.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                stop.store(true, Ordering::Relaxed);
            }
        }
    }
}

/// The wanted stems of a job in the order of [`StemKind::ALL`], without duplicates and without
/// "other" (always made). A fast job makes the ones asked for (never guitar or piano); a neural
/// job makes its engine's fixed set.
fn wanted_kinds(request: &SeparateRequest) -> Vec<StemKind> {
    match request.engine {
        StemEngine::Fast => StemKind::FAST
            .into_iter()
            .filter(|k| *k != StemKind::Other && request.kinds.contains(k))
            .collect(),
        engine => engine.neural_kinds().to_vec(),
    }
}

/// Reads and checks the file the user chose. Returns its name (without extension), its
/// extension, and its bytes.
fn read_audio_file(path: &Path) -> Result<(String, String, Vec<u8>), CommandError> {
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| error("The audio file has no name"))?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !backing::AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        return Err(CommandError::new(
            ErrorKind::UnsupportedType,
            format!("“{file_name}” is not an mp3, wav, flac, ogg or aiff file."),
        ));
    }
    let meta = std::fs::metadata(path).map_err(|e| {
        CommandError::new(
            ErrorKind::NotFound,
            format!("“{file_name}” cannot be opened: {e}"),
        )
    })?;
    if !meta.is_file() {
        return Err(CommandError::new(
            ErrorKind::NotFound,
            format!("“{file_name}” is not a file."),
        ));
    }
    if meta.len() as usize > backing::MAX_FILE_BYTES {
        return Err(CommandError::new(
            ErrorKind::TooLarge,
            format!("“{file_name}” is too large."),
        ));
    }
    let bytes =
        std::fs::read(path).map_err(|e| error(format!("“{file_name}” cannot be opened: {e}")))?;
    let name = path
        .file_stem()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or(file_name);
    Ok((name, ext, bytes))
}

/// The recording at 44.1 kHz for the neural model, resampled when it has another rate.
fn at_44100(audio: DecodedAudio) -> Result<DecodedAudio, CommandError> {
    const RATE: u32 = 44_100;
    if audio.rate == RATE {
        return Ok(audio);
    }
    if audio.duration() > backing::MAX_SECONDS {
        return Err(error(
            "The recording is too long to convert to 44.1 kHz for the neural model",
        ));
    }
    let (left, right) = std::thread::scope(|scope| {
        let l = scope.spawn(|| crate::recording::resample(&audio.left, audio.rate, RATE));
        let r = crate::recording::resample(&audio.right, audio.rate, RATE);
        (l.join().expect("a resampling worker panicked"), r)
    });
    Ok(DecodedAudio {
        rate: RATE,
        channels: audio.channels,
        left,
        right,
    })
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// One separation job, from the file to the saved song. `model_dir` is the folder of the neural
/// model when the engine is neural (the command checks that it is ready). `emit` receives the
/// progress, `cancel` stops the job between segments with [`separation::STOPPED`].
pub fn run_job(
    store: &StemStore,
    request: &SeparateRequest,
    model_dir: Option<&Path>,
    cancel: &AtomicBool,
    emit: &mut dyn FnMut(Stage, f32),
) -> Result<StemSong, CommandError> {
    let kinds = wanted_kinds(request);
    if request.engine == StemEngine::Fast && kinds.is_empty() {
        return Err(error("Choose at least one stem to separate."));
    }
    if request.engine.is_neural() && model_dir.is_none() {
        return Err(error("The neural model is not downloaded."));
    }
    let strong = request.engine == StemEngine::Fast
        && request.strong_drums
        && kinds.contains(&StemKind::Drums);

    emit(Stage::Reading, 0.0);
    let (name, ext, bytes) = read_audio_file(Path::new(&request.path))?;
    let id = store::song_id(&bytes, request.engine, &kinds, strong);
    let source = store::Source::of(Path::new(&request.path), &bytes);
    if let Some(song) = store.get(&id) {
        // Saved before the original was remembered, or opened from a file: remember it now.
        let song = store.remember_source(&song, &source).unwrap_or(song);
        emit(Stage::Done, 1.0);
        return Ok(song);
    }
    emit(Stage::Reading, 0.3);
    let mut audio = backing::decode(bytes, Some(&ext)).or_kind(ErrorKind::Audio)?;
    if audio.frames() == 0 || audio.duration() > backing::MAX_SECONDS {
        return Err(error("The recording is empty or too long"));
    }
    if request.engine.is_neural() {
        audio = at_44100(audio)?;
    }
    emit(Stage::Reading, 1.0);

    let staging = store.staging(&id).or_kind(ErrorKind::Audio)?;
    let mut sink = wav::WavSink::new(staging.path(), audio.rate);
    let mut last = -1.0f32;
    let mut progress = |fraction: f32| {
        // About one event per percent is enough for a progress bar.
        if fraction - last >= 0.01 || fraction >= 1.0 {
            last = fraction;
            emit(Stage::Separating, fraction.clamp(0.0, 1.0));
        }
    };
    let neural_report = || Report {
        mono: stereo::is_mono(&audio.left, &audio.right),
        skipped: Vec::new(),
        panned_share: 0.0,
    };
    let report = match (request.engine, model_dir) {
        (StemEngine::Neural, Some(dir)) => {
            let model = umx::Model::load(dir).or_kind(ErrorKind::Audio)?;
            umx::separate(&model, &audio, &mut sink, cancel, &mut progress)
                .or_kind(ErrorKind::Audio)?;
            neural_report()
        }
        (engine, Some(dir)) if engine.onnx_model().is_some() => {
            let id = engine.onnx_model().expect("checked in the guard");
            let contract = onnx::Contract::by_name(id.id()).expect("every model has a contract");
            let model = onnx::Model::load(&models::model_file(dir, id), &contract)
                .or_kind(ErrorKind::Audio)?;
            onnx::separate(&model, &audio, &mut sink, cancel, &mut progress)
                .or_kind(ErrorKind::Audio)?;
            neural_report()
        }
        _ => {
            let mut options = Options::for_kinds(&kinds);
            if strong {
                options = options.strong_drums();
            }
            separation::separate(&audio, &options, &mut sink, cancel, &mut progress)
                .or_kind(ErrorKind::Audio)?
        }
    };
    if cancel.load(Ordering::Relaxed) {
        return Err(error(separation::STOPPED));
    }

    emit(Stage::Saving, 0.0);
    let stems = sink.finish().or_kind(ErrorKind::Audio)?;
    let song = StemSong {
        id,
        name,
        duration_seconds: audio.duration(),
        sample_rate: audio.rate,
        engine: request.engine,
        strong_drums: strong,
        bytes: stems.iter().map(|s| s.bytes).sum(),
        stems,
        mono: report.mono,
        skipped: report.skipped,
        panned_share: report.panned_share,
        created_at_ms: now_ms(),
        pinned: false,
        last_opened: None,
        saved_path: None,
        has_original: false,
        tempo: None,
    };
    source.write(staging.path()).or_kind(ErrorKind::Audio)?;
    store.commit(staging, &song).or_kind(ErrorKind::Audio)?;
    emit(Stage::Saving, 1.0);
    emit(Stage::Done, 1.0);
    // As the list shows it (`has_original` worked out from the source file).
    Ok(store.get(&song.id).unwrap_or(song))
}

/// Separates a recording into stems (or returns the saved ones). Emits `stems-progress`
/// (`{ stage: "reading" | "separating" | "saving" | "done", fraction }`). A stopped job
/// fails with [`separation::STOPPED`].
#[tauri::command]
pub async fn stems_separate<R: Runtime>(
    app: AppHandle<R>,
    store: State<'_, StemStore>,
    run: State<'_, StemsRun>,
    request: SeparateRequest,
) -> Result<StemSong, CommandError> {
    let model_dir = if request.engine == StemEngine::Neural {
        if !umx_model::is_ready(&app) {
            return Err(error("The neural model is not downloaded."));
        }
        Some(umx_model::model_dir(&app).or_kind(ErrorKind::Audio)?)
    } else if let Some(id) = request.engine.onnx_model() {
        if !models::is_ready(&app, id) {
            return Err(error(format!("{} is not downloaded.", id.info().label)));
        }
        Some(models::model_dir(&app, id).or_kind(ErrorKind::Audio)?)
    } else {
        None
    };
    let store = store.inner().clone();
    let stop = run.start();
    let worker = {
        let stop = stop.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut emit = |stage: Stage, fraction: f32| {
                let stage = match stage {
                    Stage::Reading => "reading",
                    Stage::Separating => "separating",
                    Stage::Saving => "saving",
                    Stage::Done => "done",
                };
                let _ = app.emit("stems-progress", Progress { stage, fraction });
            };
            run_job(&store, &request, model_dir.as_deref(), &stop, &mut emit)
        })
    };
    let result = worker.await;
    run.finish(&stop);
    match result {
        Ok(song) => song,
        Err(_) => Err(error("Stem separation failed.")),
    }
}

/// Stops the running separation. Its call fails with [`separation::STOPPED`].
#[tauri::command]
pub fn stems_cancel(run: State<'_, StemsRun>) {
    run.cancel();
}

/// The separated songs, newest first.
#[tauri::command(async)]
pub fn stems_list(store: State<'_, StemStore>) -> Vec<StemSong> {
    store.list()
}

/// Marks the song as opened now (the page calls it when a card is opened).
#[tauri::command(async)]
pub fn stems_touch(store: State<'_, StemStore>, id: String) -> Result<(), CommandError> {
    store.touch(&id).map(drop).or_kind(ErrorKind::Audio)
}

/// Keeps the song in the cache for good (`pinned`), or lets it be evicted again.
#[tauri::command(async)]
pub fn stems_pin(
    store: State<'_, StemStore>,
    id: String,
    pinned: bool,
) -> Result<(), CommandError> {
    store.pin(&id, pinned).map(drop).or_kind(ErrorKind::Audio)
}

#[tauri::command(async)]
pub fn stems_cache_info(store: State<'_, StemStore>) -> StemCacheInfo {
    store.info()
}

#[tauri::command(async)]
pub fn stems_delete(store: State<'_, StemStore>, id: String) -> Result<(), CommandError> {
    store.delete(&id).or_kind(ErrorKind::Audio)
}

/// Deletes every separated song (and stops a running job). Returns the bytes freed.
#[tauri::command(async)]
pub fn stems_clear(
    store: State<'_, StemStore>,
    run: State<'_, StemsRun>,
) -> Result<u64, CommandError> {
    run.cancel();
    store.clear().or_kind(ErrorKind::Audio)
}

/// The WAV file of one stem, as raw bytes.
#[tauri::command(async)]
pub fn stems_read(
    store: State<'_, StemStore>,
    id: String,
    kind: StemKind,
) -> Result<tauri::ipc::Response, CommandError> {
    let path: PathBuf = store.stem_path(&id, kind).or_kind(ErrorKind::Audio)?;
    let song = store
        .get(&id)
        .filter(|s| s.stems.iter().any(|i| i.kind == kind));
    if song.is_none() {
        return Err(CommandError::new(
            ErrorKind::NotFound,
            "That stem is not saved any more.",
        ));
    }
    let bytes = std::fs::read(&path).map_err(|e| error(format!("The stem cannot be read: {e}")))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// The stems added up with the given gains and slowed to `speed` without changing the pitch,
/// as a 16-bit stereo WAV file.
#[tauri::command]
pub async fn stems_render_mix(
    store: State<'_, StemStore>,
    id: String,
    request: MixRequest,
) -> Result<tauri::ipc::Response, CommandError> {
    mix::validate(&request.gains, request.speed).or_kind(ErrorKind::Audio)?;
    let store = store.inner().clone();
    let song = store.get(&id).ok_or_else(|| {
        CommandError::new(ErrorKind::NotFound, "That song is not saved any more.")
    })?;
    let rendered = tauri::async_runtime::spawn_blocking(move || {
        mix::render(&store, &song, &request.gains, request.speed)
    })
    .await
    .map_err(|_| error("The mix could not be rendered."))?;
    rendered
        .map(tauri::ipc::Response::new)
        .or_kind(ErrorKind::Audio)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::separation::synth;

    fn write_wav(path: &Path, rate: u32, left: &[f32], right: &[f32]) {
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(path, spec).unwrap();
        for (l, r) in left.iter().zip(right) {
            w.write_sample((l * 16_000.0) as i16).unwrap();
            w.write_sample((r * 16_000.0) as i16).unwrap();
        }
        w.finalize().unwrap();
    }

    fn request(path: &Path, kinds: &[StemKind]) -> SeparateRequest {
        SeparateRequest {
            path: path.to_string_lossy().into_owned(),
            kinds: kinds.to_vec(),
            engine: StemEngine::Fast,
            strong_drums: false,
        }
    }

    fn job(
        store: &StemStore,
        request: &SeparateRequest,
        cancel: &AtomicBool,
    ) -> (Result<StemSong, CommandError>, Vec<(Stage, f32)>) {
        let mut events = Vec::new();
        let result = run_job(store, request, None, cancel, &mut |s, f| {
            events.push((s, f))
        });
        (result, events)
    }

    #[test]
    fn the_wanted_stems_are_ordered_deduplicated_and_never_include_other() {
        let r = request(
            Path::new("x.wav"),
            &[
                StemKind::Vocals,
                StemKind::Other,
                StemKind::Drums,
                StemKind::Vocals,
            ],
        );
        assert_eq!(wanted_kinds(&r), [StemKind::Drums, StemKind::Vocals]);
        let neural = SeparateRequest {
            engine: StemEngine::Neural,
            kinds: vec![],
            ..r
        };
        assert_eq!(
            wanted_kinds(&neural),
            [StemKind::Drums, StemKind::Bass, StemKind::Vocals]
        );
    }

    #[test]
    fn the_fast_engine_never_makes_guitar_or_piano_even_when_asked() {
        let r = request(
            Path::new("x.wav"),
            &[
                StemKind::Guitar,
                StemKind::Piano,
                StemKind::Drums,
                StemKind::Other,
            ],
        );
        assert_eq!(wanted_kinds(&r), [StemKind::Drums]);
        let only_guitar = request(Path::new("x.wav"), &[StemKind::Guitar, StemKind::Piano]);
        assert!(wanted_kinds(&only_guitar).is_empty());
    }

    #[test]
    fn the_stem_kinds_serialise_by_name_and_keep_the_list_order() {
        for (kind, name) in [
            (StemKind::Drums, "drums"),
            (StemKind::Bass, "bass"),
            (StemKind::Vocals, "vocals"),
            (StemKind::Guitar, "guitar"),
            (StemKind::Piano, "piano"),
            (StemKind::Panned, "panned"),
            (StemKind::Other, "other"),
        ] {
            assert_eq!(kind.id(), name);
            assert_eq!(serde_json::to_value(kind).unwrap(), name);
            assert_eq!(StemKind::from_id(name), Some(kind));
        }
        assert_eq!(StemKind::from_id("synth"), None);
        let mut sorted = StemKind::ALL;
        sorted.sort();
        assert_eq!(sorted, StemKind::ALL, "ALL is in the saved/listed order");
        assert!(!StemKind::FAST.contains(&StemKind::Guitar));
        assert!(!StemKind::FAST.contains(&StemKind::Piano));
    }

    #[test]
    fn a_file_that_is_not_audio_is_refused_before_it_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let store = StemStore::new(dir.path().join("stems"));
        let cancel = AtomicBool::new(false);
        let txt = dir.path().join("notes.txt");
        std::fs::write(&txt, "hello").unwrap();
        let err = job(&store, &request(&txt, &[StemKind::Drums]), &cancel)
            .0
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::UnsupportedType);
        let missing = dir.path().join("missing.wav");
        let err = job(&store, &request(&missing, &[StemKind::Drums]), &cancel)
            .0
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::NotFound);
        // A folder with an audio name is not a file.
        let folder = dir.path().join("folder.wav");
        std::fs::create_dir(&folder).unwrap();
        let err = job(&store, &request(&folder, &[StemKind::Drums]), &cancel)
            .0
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::NotFound);
        // Right extension, wrong content.
        let fake = dir.path().join("fake.wav");
        std::fs::write(&fake, "this is not audio").unwrap();
        assert!(
            job(&store, &request(&fake, &[StemKind::Drums]), &cancel)
                .0
                .is_err()
        );
        assert!(store.list().is_empty());
    }

    #[test]
    fn no_stem_chosen_and_the_neural_engine_without_a_model_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let store = StemStore::new(dir.path().join("stems"));
        let cancel = AtomicBool::new(false);
        let path = dir.path().join("a.wav");
        write_wav(&path, 44_100, &[0.1; 100], &[0.1; 100]);
        let err = job(&store, &request(&path, &[StemKind::Other]), &cancel)
            .0
            .unwrap_err();
        assert!(err.message.contains("at least one stem"), "{err}");
        let neural = SeparateRequest {
            engine: StemEngine::Neural,
            ..request(&path, &[])
        };
        let err = job(&store, &neural, &cancel).0.unwrap_err();
        assert_eq!(err.message, "The neural model is not downloaded.");
    }

    #[test]
    fn the_onnx_engines_have_their_own_names_models_and_stems() {
        let names = [
            (StemEngine::Fast, "fast"),
            (StemEngine::Neural, "neural"),
            (StemEngine::Scnet, "scnet"),
            (StemEngine::ScnetXl, "scnet-xl"),
            (StemEngine::Htdemucs, "htdemucs"),
            (StemEngine::Htdemucs6s, "htdemucs-6s"),
        ];
        for (engine, name) in names {
            assert_eq!(serde_json::to_value(engine).unwrap(), name);
            assert_eq!(
                serde_json::from_value::<StemEngine>(name.into()).unwrap(),
                engine
            );
            assert_eq!(engine.is_neural(), engine != StemEngine::Fast);
        }
        assert_eq!(StemEngine::Scnet.onnx_model(), Some(models::ModelId::Scnet));
        assert_eq!(
            StemEngine::ScnetXl.onnx_model(),
            Some(models::ModelId::ScnetXl)
        );
        assert_eq!(
            StemEngine::Htdemucs.onnx_model(),
            Some(models::ModelId::Htdemucs)
        );
        assert_eq!(
            StemEngine::Htdemucs6s.onnx_model(),
            Some(models::ModelId::Htdemucs6s)
        );
        assert_eq!(StemEngine::Neural.onnx_model(), None);
        assert_eq!(StemEngine::Fast.onnx_model(), None);
        for engine in [StemEngine::Scnet, StemEngine::ScnetXl, StemEngine::Htdemucs] {
            let r = SeparateRequest {
                engine,
                kinds: vec![],
                path: "x.wav".into(),
                strong_drums: false,
            };
            assert_eq!(
                wanted_kinds(&r),
                [StemKind::Drums, StemKind::Bass, StemKind::Vocals]
            );
        }
        // Only the 6-source engine also makes guitar and piano.
        let six = SeparateRequest {
            engine: StemEngine::Htdemucs6s,
            kinds: vec![],
            path: "x.wav".into(),
            strong_drums: false,
        };
        assert_eq!(
            wanted_kinds(&six),
            [
                StemKind::Drums,
                StemKind::Bass,
                StemKind::Vocals,
                StemKind::Guitar,
                StemKind::Piano
            ]
        );
        // Every engine gets its own cache entry for the same song.
        let ids: std::collections::HashSet<_> = names
            .iter()
            .map(|(e, _)| store::song_id(b"audio", *e, &[StemKind::Drums], false))
            .collect();
        assert_eq!(ids.len(), names.len());
    }

    #[test]
    fn an_onnx_engine_without_its_model_is_refused_and_a_broken_file_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = StemStore::new(dir.path().join("stems"));
        let cancel = AtomicBool::new(false);
        let path = dir.path().join("a.wav");
        write_wav(&path, 44_100, &[0.1; 2_000], &[0.1; 2_000]);
        for engine in [
            StemEngine::Scnet,
            StemEngine::ScnetXl,
            StemEngine::Htdemucs,
            StemEngine::Htdemucs6s,
        ] {
            let r = SeparateRequest {
                engine,
                ..request(&path, &[])
            };
            let err = job(&store, &r, &cancel).0.unwrap_err();
            assert_eq!(err.message, "The neural model is not downloaded.");
        }
        // A folder whose model file is not an ONNX file: the job fails cleanly.
        let models = dir.path().join("model");
        std::fs::create_dir_all(&models).unwrap();
        std::fs::write(models.join("scnet_cpu.onnx"), b"not onnx").unwrap();
        let r = SeparateRequest {
            engine: StemEngine::Scnet,
            ..request(&path, &[])
        };
        let mut events = Vec::new();
        let result = run_job(
            &store,
            &r,
            Some(&models),
            &cancel,
            &mut |stage, fraction| events.push((stage, fraction)),
        );
        assert!(result.is_err());
        assert!(store.list().is_empty(), "nothing was saved");
    }

    #[test]
    fn a_job_saves_stems_that_add_up_and_a_second_job_reuses_them() {
        let dir = tempfile::tempdir().unwrap();
        let store = StemStore::new(dir.path().join("stems"));
        let band = synth::band(6.0);
        let path = dir.path().join("Band Song.wav");
        write_wav(&path, synth::RATE, &band.mix.left, &band.mix.right);
        let kinds = [StemKind::Drums, StemKind::Bass, StemKind::Vocals];
        let cancel = AtomicBool::new(false);

        let (first, events) = job(&store, &request(&path, &kinds), &cancel);
        let song = first.unwrap();
        assert_eq!(song.name, "Band Song");
        assert_eq!(song.sample_rate, synth::RATE);
        assert!((song.duration_seconds - 6.0).abs() < 0.01);
        assert!(!song.mono && song.skipped.is_empty());
        let made: Vec<_> = song.stems.iter().map(|s| s.kind).collect();
        assert_eq!(
            made,
            [
                StemKind::Drums,
                StemKind::Bass,
                StemKind::Vocals,
                StemKind::Other
            ]
        );
        let frames = band.mix.left.len();
        for s in &song.stems {
            assert_eq!(s.bytes, 44 + frames as u64 * 4);
        }
        assert_eq!(song.bytes, song.stems.iter().map(|s| s.bytes).sum::<u64>());
        // Progress goes reading, separating, saving, done and ends at 1.
        let stages: Vec<_> = events.iter().map(|e| e.0).collect();
        let first_of = |s| stages.iter().position(|x| *x == s).unwrap();
        assert!(first_of(Stage::Reading) < first_of(Stage::Separating));
        assert!(first_of(Stage::Separating) < first_of(Stage::Saving));
        assert!(first_of(Stage::Saving) < first_of(Stage::Done));
        assert_eq!(events.last().unwrap(), &(Stage::Done, 1.0));
        // The saved stems add up to the mix (16-bit rounding aside).
        let (mut sum_l, mut sum_r) = (vec![0.0f32; frames], vec![0.0f32; frames]);
        for s in &song.stems {
            let mut pcm = wav::Pcm16::open(&store.stem_path(&song.id, s.kind).unwrap()).unwrap();
            let (mut l, mut r) = (Vec::new(), Vec::new());
            while pcm.read_block(&mut l, &mut r, 1 << 16).unwrap() > 0 {}
            for i in 0..frames {
                sum_l[i] += l[i];
                sum_r[i] += r[i];
            }
        }
        let err: f32 = band
            .mix
            .left
            .iter()
            .zip(&sum_l)
            .map(|(m, s)| (m * 16_000.0 / 32_768.0 - s).powi(2))
            .sum::<f32>()
            / band.mix.left.iter().map(|m| m * m).sum::<f32>();
        assert!(err < 1e-4, "relative error {err}");
        assert_eq!(sum_r.len(), frames);

        // Same file, same options: the saved song at once, no separation.
        let (again, events) = job(&store, &request(&path, &kinds), &cancel);
        assert_eq!(again.unwrap(), song);
        assert_eq!(events.last().unwrap(), &(Stage::Done, 1.0));
        assert!(events.iter().all(|e| e.0 != Stage::Separating));
        // Another option is another song; the order of the kinds does not matter.
        let reordered = [StemKind::Vocals, StemKind::Drums, StemKind::Bass];
        assert_eq!(
            job(&store, &request(&path, &reordered), &cancel)
                .0
                .unwrap()
                .id,
            song.id
        );
        let other = job(&store, &request(&path, &[StemKind::Drums]), &cancel)
            .0
            .unwrap();
        assert_ne!(other.id, song.id);
        assert_eq!(store.list().len(), 2);
    }

    #[test]
    fn a_mono_file_reports_the_stems_it_could_not_make() {
        let dir = tempfile::tempdir().unwrap();
        let store = StemStore::new(dir.path().join("stems"));
        let band = synth::band(4.0);
        let path = dir.path().join("mono.wav");
        write_wav(&path, synth::RATE, &band.mix.left, &band.mix.left);
        let song = job(
            &store,
            &request(
                &path,
                &[StemKind::Drums, StemKind::Vocals, StemKind::Panned],
            ),
            &AtomicBool::new(false),
        )
        .0
        .unwrap();
        assert!(song.mono);
        assert_eq!(song.skipped, [StemKind::Vocals, StemKind::Panned]);
        let made: Vec<_> = song.stems.iter().map(|s| s.kind).collect();
        assert_eq!(made, [StemKind::Drums, StemKind::Other]);
    }

    #[test]
    fn a_cancelled_job_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let stems = dir.path().join("stems");
        let store = StemStore::new(stems.clone());
        let band = synth::band(3.0);
        let path = dir.path().join("a.wav");
        write_wav(&path, synth::RATE, &band.mix.left, &band.mix.right);
        let (result, _) = job(
            &store,
            &request(&path, &[StemKind::Drums]),
            &AtomicBool::new(true),
        );
        assert_eq!(result.unwrap_err().message, separation::STOPPED);
        assert!(store.list().is_empty());
        let leftovers = std::fs::read_dir(&stems).map_or(0, |d| d.count());
        assert_eq!(leftovers, 0);
    }

    #[test]
    fn a_new_job_stops_the_old_one() {
        let run = StemsRun::default();
        let first = run.start();
        let second = run.start();
        assert!(first.load(Ordering::Relaxed));
        assert!(!second.load(Ordering::Relaxed));
        run.cancel();
        assert!(second.load(Ordering::Relaxed));
        run.finish(&second);
        run.cancel();
    }

    /// A stand-in for an HTDemucs graph with `gains.len()` sources: the spectral branch is zero
    /// and the time branch returns `gains[i]` times the (standardised) waveform.
    fn stub_graph(
        c: onnx::Contract,
        gains: &'static [f32],
    ) -> impl FnMut(&[Vec<f32>]) -> Result<Vec<Vec<f32>>, String> {
        move |inputs| {
            let spectral = vec![0.0f32; c.output_shape(onnx::Out::Cac).iter().product()];
            let mut wave = Vec::new();
            for g in gains {
                wave.extend(inputs[0].iter().map(|v| v * g));
            }
            Ok(vec![spectral, wave])
        }
    }

    /// Separates a short synthetic recording with the stub, writes it through the WAV sink and
    /// commits it to `store` as a song of `engine`.
    fn stub_song(
        store: &StemStore,
        engine: StemEngine,
        contract: onnx::Contract,
        gains: &'static [f32],
        audio: &DecodedAudio,
    ) -> StemSong {
        let contract = onnx::Contract {
            segment: 20_000,
            ..contract
        };
        let id = store::song_id(b"stub", engine, engine.neural_kinds(), false);
        let staging = store.staging(&id).unwrap();
        let mut sink = wav::WavSink::new(staging.path(), audio.rate);
        onnx::separate_with(
            &contract,
            &mut stub_graph(contract, gains),
            audio,
            &mut sink,
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .unwrap();
        let stems = sink.finish().unwrap();
        let song = StemSong {
            id,
            name: "Stub".into(),
            duration_seconds: audio.duration(),
            sample_rate: audio.rate,
            engine,
            strong_drums: false,
            bytes: stems.iter().map(|s| s.bytes).sum(),
            stems,
            mono: false,
            skipped: vec![],
            panned_share: 0.0,
            created_at_ms: 1,
            pinned: false,
            last_opened: None,
            saved_path: None,
            has_original: false,
            tempo: None,
        };
        store.commit(staging, &song).unwrap();
        song
    }

    fn stub_audio(len: usize) -> DecodedAudio {
        let wave = |step: f32| -> Vec<f32> {
            (0..len)
                .map(|i| 0.4 * (i as f32 * step).sin() + 0.1 * (i as f32 * 0.5 * step).cos())
                .collect()
        };
        DecodedAudio {
            rate: 44_100,
            channels: 2,
            left: wave(0.05),
            right: wave(0.021),
        }
    }

    fn mix_of(
        store: &StemStore,
        song: &StemSong,
        gains: &[(StemKind, f32)],
    ) -> (Vec<f32>, Vec<f32>) {
        let map: BTreeMap<StemKind, f32> = gains.iter().copied().collect();
        let bytes = mix::render(store, song, &map, 1.0).unwrap();
        let path = std::env::temp_dir().join(format!("sb-mix-{}-{}.wav", song.id, now_ms()));
        std::fs::write(&path, bytes).unwrap();
        let mut pcm = wav::Pcm16::open(&path).unwrap();
        let (mut l, mut r) = (Vec::new(), Vec::new());
        while pcm.read_block(&mut l, &mut r, 1 << 16).unwrap() > 0 {}
        let _ = std::fs::remove_file(&path);
        (l, r)
    }

    fn rms_err(reference: &[f32], estimate: &[f32]) -> f32 {
        let n = reference.len().min(estimate.len()) as f32;
        (reference
            .iter()
            .zip(estimate)
            .map(|(a, b)| (a - b).powi(2))
            .sum::<f32>()
            / n)
            .sqrt()
    }

    /// In the model's source order: drums, bass, other, vocals, guitar, piano.
    const SIX: [f32; 6] = [0.30, 0.15, 0.10, 0.20, 0.15, 0.10];
    const FOUR: [f32; 4] = [0.4, 0.3, 0.2, 0.1];

    #[test]
    fn a_six_source_stub_is_saved_listed_and_mixed_as_six_stems_plus_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let store = StemStore::new(dir.path().join("stems"));
        let audio = stub_audio(57_000);
        let song = stub_song(
            &store,
            StemEngine::Htdemucs6s,
            onnx::HTDEMUCS_6S,
            &SIX,
            &audio,
        );
        // The six sources of the model, in the saved order: guitar and piano after the vocals.
        let kinds: Vec<_> = song.stems.iter().map(|s| s.kind).collect();
        assert_eq!(
            kinds,
            [
                StemKind::Drums,
                StemKind::Bass,
                StemKind::Vocals,
                StemKind::Guitar,
                StemKind::Piano,
                StemKind::Other
            ]
        );
        let frames = audio.frames() as u64;
        assert!(song.stems.iter().all(|s| s.bytes == 44 + frames * 4));
        for k in &kinds {
            assert!(store.stem_path(&song.id, *k).unwrap().exists());
        }
        assert_eq!(store.get(&song.id).unwrap().stems, song.stems);

        // Everything on: the stems add back up to the recording.
        let all: Vec<_> = kinds.iter().map(|k| (*k, 1.0)).collect();
        let (l, r) = mix_of(&store, &song, &all);
        assert_eq!(l.len(), audio.frames());
        assert!(
            rms_err(&audio.left, &l) < 5e-3,
            "{}",
            rms_err(&audio.left, &l)
        );
        assert!(rms_err(&audio.right, &r) < 5e-3);
        // Mute the guitar: exactly its share (0.15 of the input) is gone.
        let no_guitar: Vec<_> = all
            .iter()
            .map(|(k, g)| (*k, if *k == StemKind::Guitar { 0.0 } else { *g }))
            .collect();
        let (l, _) = mix_of(&store, &song, &no_guitar);
        let want: Vec<f32> = audio.left.iter().map(|v| v * 0.85).collect();
        assert!(rms_err(&want, &l) < 5e-3);
        // Solo the piano (a stem without a gain is silent): its share only.
        let (l, _) = mix_of(&store, &song, &[(StemKind::Piano, 1.0)]);
        let want: Vec<f32> = audio.left.iter().map(|v| v * 0.10).collect();
        assert!(rms_err(&want, &l) < 5e-3);
        // Half volume on guitar and piano.
        let half = [
            (StemKind::Drums, 1.0),
            (StemKind::Bass, 1.0),
            (StemKind::Vocals, 1.0),
            (StemKind::Guitar, 0.5),
            (StemKind::Piano, 0.5),
            (StemKind::Other, 1.0),
        ];
        let (l, _) = mix_of(&store, &song, &half);
        let want: Vec<f32> = audio.left.iter().map(|v| v * (1.0 - 0.5 * 0.25)).collect();
        assert!(rms_err(&want, &l) < 5e-3);
        // Out-of-range gains for the new kinds are refused like any other.
        let bad = BTreeMap::from([(StemKind::Guitar, 1.5)]);
        assert!(mix::validate(&bad, 1.0).unwrap_err().contains("guitar"));
    }

    #[test]
    fn the_four_stem_path_is_unchanged_next_to_the_six_stem_one() {
        let dir = tempfile::tempdir().unwrap();
        let store = StemStore::new(dir.path().join("stems"));
        let audio = stub_audio(45_000);
        let four = stub_song(&store, StemEngine::Htdemucs, onnx::HTDEMUCS, &FOUR, &audio);
        let kinds: Vec<_> = four.stems.iter().map(|s| s.kind).collect();
        assert_eq!(
            kinds,
            [
                StemKind::Drums,
                StemKind::Bass,
                StemKind::Vocals,
                StemKind::Other
            ]
        );
        assert!(!kinds.contains(&StemKind::Guitar) && !kinds.contains(&StemKind::Piano));
        let all: Vec<_> = kinds.iter().map(|k| (*k, 1.0)).collect();
        let (l, _) = mix_of(&store, &four, &all);
        assert!(rms_err(&audio.left, &l) < 5e-3);
        // Same recording, other engine: another song in the cache, not a replacement.
        let six = stub_song(
            &store,
            StemEngine::Htdemucs6s,
            onnx::HTDEMUCS_6S,
            &SIX,
            &audio,
        );
        assert_ne!(four.id, six.id);
        assert_eq!(store.list().len(), 2);
        // The ids of the four-part engines do not depend on guitar or piano existing.
        assert_eq!(
            four.id,
            store::song_id(
                b"stub",
                StemEngine::Htdemucs,
                &[StemKind::Drums, StemKind::Bass, StemKind::Vocals],
                false
            )
        );
    }

    #[test]
    fn a_six_stem_song_round_trips_through_a_sbstems_file_and_a_four_stem_one_still_opens() {
        let dir = tempfile::tempdir().unwrap();
        let store = StemStore::new(dir.path().join("stems"));
        let audio = stub_audio(30_000);
        let six = stub_song(
            &store,
            StemEngine::Htdemucs6s,
            onnx::HTDEMUCS_6S,
            &SIX,
            &audio,
        );
        let four = stub_song(&store, StemEngine::Htdemucs, onnx::HTDEMUCS, &FOUR, &audio);
        let cancel = AtomicBool::new(false);
        let fresh = StemStore::new(dir.path().join("elsewhere"));
        for song in [&six, &four] {
            let file = dir.path().join(format!("{}.sbstems", song.id));
            let req = bundle::SaveRequest {
                id: song.id.clone(),
                dest: file.to_string_lossy().into_owned(),
                include_original: false,
                state: None,
            };
            bundle::save(&store, &req, "1.0.0", &cancel, &mut |_| {}).unwrap();
            let opened = bundle::open(&fresh, &file, &cancel, &mut |_| {}).unwrap();
            assert_eq!(opened.engine, song.engine);
            assert_eq!(opened.stems, song.stems);
            for info in &song.stems {
                let a = std::fs::read(store.stem_path(&song.id, info.kind).unwrap()).unwrap();
                let b = std::fs::read(fresh.stem_path(&song.id, info.kind).unwrap()).unwrap();
                assert_eq!(a, b, "{} {}", song.id, info.kind.id());
            }
        }
        // The six-stem file lists guitar and piano in its manifest, the four-stem one does not.
        let manifest_of = |song: &StemSong| -> String {
            let file = dir.path().join(format!("{}.sbstems", song.id));
            let mut zip = zip::ZipArchive::new(std::fs::File::open(file).unwrap()).unwrap();
            let mut text = String::new();
            std::io::Read::read_to_string(&mut zip.by_name("manifest.json").unwrap(), &mut text)
                .unwrap();
            text
        };
        let six_manifest = manifest_of(&six);
        assert!(six_manifest.contains("\"htdemucs-6s\""));
        assert!(
            six_manifest.contains("stems/guitar.flac") && six_manifest.contains("stems/piano.flac")
        );
        let four_manifest = manifest_of(&four);
        assert!(!four_manifest.contains("guitar") && !four_manifest.contains("piano"));
        assert!(
            four_manifest.contains("\"version\":1") || four_manifest.contains("\"version\": 1")
        );
    }

    #[test]
    fn a_neural_file_at_another_rate_is_resampled_to_44100() {
        let tone: Vec<f32> = (0..48_000).map(|i| (i as f32 * 0.05).sin() * 0.3).collect();
        let audio = DecodedAudio {
            rate: 48_000,
            channels: 2,
            left: tone.clone(),
            right: tone,
        };
        let out = at_44100(audio).unwrap();
        assert_eq!(
            (out.rate, out.left.len(), out.right.len()),
            (44_100, 44_100, 44_100)
        );
    }
}
