//! Plays the engine through the default audio output (CoreAudio, WASAPI,
//! ALSA/PulseAudio via cpal).
//!
//! The stream lives on its own thread (cpal streams cannot move between
//! threads on every platform). The engine sits behind a mutex that the audio
//! callback only `try_lock`s: if the UI holds it at that moment the callback
//! outputs silence for one buffer instead of waiting.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, TryLockError};
use std::thread::JoinHandle;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use super::engine::Engine;

/// Interleaved scratch size (frames) used when the device asks for more.
const MAX_FRAMES: usize = 8_192;
/// The buffer the output asks for while the monitor track listens (frames),
/// when the device allows it: a short way from the input to the speakers.
pub const LOW_LATENCY_FRAMES: u32 = 128;
/// About 5 ms at 48 kHz. Large default device callbacks also delay isolated plugins.
const TARGET_BUFFER_FRAMES: u32 = 256;

/// Whether an output runs with the small buffer of [`LOW_LATENCY_FRAMES`]: while the monitor
/// track listens, or while a MIDI lane is played live (armed or monitored), so a pad or key is
/// heard a few ms after it is hit. Every [`Output::open`] asks this.
pub fn wants_low_latency(monitor_open: bool, midi_live: bool) -> bool {
    monitor_open || midi_live
}

/// What the callback publishes for the UI.
#[derive(Default)]
pub struct Published {
    /// Song position (seconds, f64 bits) of what is being heard now.
    pub position: AtomicU64,
    pub playing: AtomicBool,
    /// Measured output latency (microseconds).
    pub latency_us: AtomicU32,
    /// Buffers rendered as silence because the engine was busy.
    pub dropouts: AtomicU32,
    /// Time the callback took, as a share of the buffer's duration (per mille), peak.
    pub load_permille: AtomicU32,
    /// Panics caught in the callback (the effects were switched off and
    /// playback stopped); reported once.
    pub faults: AtomicU32,
}

pub struct Output {
    pub sample_rate: u32,
    pub channels: u16,
    /// Runs with the small buffer of [`LOW_LATENCY_FRAMES`] (asked for; the
    /// device may not allow it).
    pub low_latency: bool,
    pub published: Arc<Published>,
    stop: mpsc::Sender<()>,
    thread: Option<JoinHandle<()>>,
}

/// The default device's sample rate (to build the engine before opening it).
pub fn default_sample_rate() -> Result<u32, String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or("No audio output device was found")?;
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    Ok(config.sample_rate())
}

impl Output {
    /// Opens the default output. `low_latency` asks for a small buffer (for
    /// the monitor track) when the device reports one in its range.
    pub fn open(engine: Arc<Mutex<Engine>>, low_latency: bool) -> Result<Self, String> {
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(u32, u16, Arc<Published>), String>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let thread = std::thread::Builder::new()
            .name("smart-beat-audio".into())
            .spawn(move || {
                let stream = match build_stream(engine, low_latency) {
                    Ok((stream, rate, channels, published)) => {
                        if let Err(e) = stream.play() {
                            let _ = ready_tx.send(Err(e.to_string()));
                            return;
                        }
                        let _ = ready_tx.send(Ok((rate, channels, published)));
                        stream
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                // Keep the stream alive until asked to stop (or the handle is dropped).
                let _ = stop_rx.recv();
                drop(stream);
            })
            .map_err(|e| e.to_string())?;
        let (sample_rate, channels, published) =
            ready_rx
                .recv_timeout(Duration::from_secs(5))
                .map_err(|_| "The audio output did not start".to_string())??;
        Ok(Self {
            sample_rate,
            channels,
            low_latency,
            published,
            stop: stop_tx,
            thread: Some(thread),
        })
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Renders one buffer and publishes where the song is. A panic in the
/// engine is caught: the buffer is silent and the fault is counted.
fn publish(
    engine: &mut Engine,
    (left, right): (&mut [f32], &mut [f32]),
    latency: Duration,
    shared: &Published,
) {
    if !engine.render_guarded(left, right) {
        shared.faults.fetch_add(1, Ordering::Relaxed);
    }
    // What is heard now was rendered `latency` ago.
    let heard = (engine.position() - latency.as_secs_f64()).max(0.0);
    shared.position.store(heard.to_bits(), Ordering::Relaxed);
    shared.playing.store(engine.is_active(), Ordering::Relaxed);
}

type Built = (cpal::Stream, u32, u16, Arc<Published>);

fn build_stream(engine: Arc<Mutex<Engine>>, low_latency: bool) -> Result<Built, String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or("No audio output device was found")?;
    let supported = device.default_output_config().map_err(|e| e.to_string())?;
    if supported.sample_format() != cpal::SampleFormat::F32 {
        return Err(format!(
            "The audio output uses {:?} samples; only 32-bit float output is supported yet",
            supported.sample_format()
        ));
    }
    let requested = preferred_buffer_size(*supported.buffer_size(), low_latency);
    let mut config: cpal::StreamConfig = supported.into();
    let rate = config.sample_rate;
    let channels = config.channels.max(1);
    let published = Arc::new(Published::default());
    let stream = build_with_buffer_fallback(requested, |buffer_size| {
        config.buffer_size = buffer_size;
        device.build_output_stream::<f32, _, _>(
            config,
            output_callback(engine.clone(), published.clone(), rate, channels),
            |err| eprintln!("audio output: {err}"),
            Some(Duration::from_secs(3)),
        )
    })
    .map_err(|e| e.to_string())?;
    Ok((stream, rate, channels, published))
}

fn preferred_buffer_size(
    supported: cpal::SupportedBufferSize,
    low_latency: bool,
) -> cpal::BufferSize {
    let target = if low_latency {
        LOW_LATENCY_FRAMES
    } else {
        TARGET_BUFFER_FRAMES
    };
    let frames = match supported {
        cpal::SupportedBufferSize::Range { min, max } => target.clamp(min, max),
        cpal::SupportedBufferSize::Unknown => target,
    };
    cpal::BufferSize::Fixed(frames)
}

/// Some devices reject a fixed size despite advertising a supported range.
fn build_with_buffer_fallback<T, E>(
    requested: cpal::BufferSize,
    mut build: impl FnMut(cpal::BufferSize) -> Result<T, E>,
) -> Result<T, E> {
    build(requested).or_else(|_| build(cpal::BufferSize::Default))
}

fn output_callback(
    engine: Arc<Mutex<Engine>>,
    shared: Arc<Published>,
    rate: u32,
    channels: u16,
) -> impl FnMut(&mut [f32], &cpal::OutputCallbackInfo) + Send + 'static {
    let mut left = vec![0.0f32; MAX_FRAMES];
    let mut right = vec![0.0f32; MAX_FRAMES];
    move |data: &mut [f32], info: &cpal::OutputCallbackInfo| {
        let started = std::time::Instant::now();
        let ch = channels as usize;
        let frames = (data.len() / ch).min(MAX_FRAMES);
        let ts = info.timestamp();
        let latency = ts
            .playback
            .checked_duration_since(ts.callback)
            .unwrap_or_default();
        shared
            .latency_us
            .store(latency.as_micros() as u32, Ordering::Relaxed);
        match engine.try_lock() {
            Ok(mut engine) => publish(
                &mut engine,
                (&mut left[..frames], &mut right[..frames]),
                latency,
                &shared,
            ),
            Err(TryLockError::Poisoned(poisoned)) => {
                // Something panicked while holding the engine (not the
                // callback: that one is caught below). Take it back,
                // switch the effects off and carry on.
                engine.clear_poison();
                let mut engine = poisoned.into_inner();
                engine.quarantine();
                shared.faults.fetch_add(1, Ordering::Relaxed);
                publish(
                    &mut engine,
                    (&mut left[..frames], &mut right[..frames]),
                    latency,
                    &shared,
                );
            }
            Err(TryLockError::WouldBlock) => {
                left[..frames].fill(0.0);
                right[..frames].fill(0.0);
                shared.dropouts.fetch_add(1, Ordering::Relaxed);
            }
        }
        data.fill(0.0);
        for (i, frame) in data.chunks_mut(ch).take(frames).enumerate() {
            frame[0] = left[i];
            if ch > 1 {
                frame[1] = right[i];
            }
        }
        let budget = frames as f64 / rate as f64;
        let load = (started.elapsed().as_secs_f64() / budget * 1000.0) as u32;
        shared.load_permille.fetch_max(load, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn low_latency_buffer_respects_device_limits() {
        use cpal::{BufferSize::Fixed, SupportedBufferSize::*};
        assert_eq!(
            preferred_buffer_size(Range { min: 32, max: 2048 }, false),
            Fixed(256)
        );
        assert_eq!(
            preferred_buffer_size(
                Range {
                    min: 512,
                    max: 2048
                },
                false
            ),
            Fixed(512)
        );
        assert_eq!(
            preferred_buffer_size(Range { min: 32, max: 128 }, false),
            Fixed(128)
        );
        assert_eq!(preferred_buffer_size(Unknown, false), Fixed(256));
    }

    #[test]
    fn monitoring_requests_a_smaller_buffer_with_the_same_device_limits() {
        use cpal::{BufferSize::Fixed, SupportedBufferSize::*};
        assert_eq!(
            preferred_buffer_size(Range { min: 32, max: 2048 }, true),
            Fixed(128)
        );
        assert_eq!(
            preferred_buffer_size(
                Range {
                    min: 256,
                    max: 2048
                },
                true
            ),
            Fixed(256)
        );
        assert_eq!(
            preferred_buffer_size(Range { min: 32, max: 64 }, true),
            Fixed(64)
        );
        assert_eq!(preferred_buffer_size(Unknown, true), Fixed(128));
    }

    #[test]
    fn an_armed_midi_lane_asks_for_the_small_buffer_like_the_monitor() {
        assert!(!wants_low_latency(false, false));
        assert!(wants_low_latency(true, false));
        assert!(wants_low_latency(false, true));
        assert!(wants_low_latency(true, true));
        // 128 frames at 48 kHz: 2.7 ms in the buffer instead of 5.3 ms.
        assert_eq!(
            preferred_buffer_size(
                cpal::SupportedBufferSize::Range { min: 15, max: 4096 },
                wants_low_latency(false, true)
            ),
            cpal::BufferSize::Fixed(LOW_LATENCY_FRAMES)
        );
    }

    #[test]
    fn rejected_fixed_buffer_retries_device_default() {
        let mut attempts = Vec::new();
        let result = build_with_buffer_fallback(cpal::BufferSize::Fixed(256), |size| {
            attempts.push(size);
            match size {
                cpal::BufferSize::Fixed(_) => Err("fixed buffer rejected"),
                cpal::BufferSize::Default => Ok("stream"),
            }
        });
        assert_eq!(result, Ok("stream"));
        assert_eq!(
            attempts,
            [cpal::BufferSize::Fixed(256), cpal::BufferSize::Default]
        );
    }

    #[test]
    fn accepted_fixed_buffer_does_not_open_another_stream() {
        let mut attempts = 0;
        let result: Result<(), ()> =
            build_with_buffer_fallback(cpal::BufferSize::Fixed(256), |_| {
                attempts += 1;
                Ok(())
            });
        assert!(result.is_ok());
        assert_eq!(attempts, 1);
    }

    #[test]
    fn default_buffer_failure_is_returned_without_more_retries() {
        let mut attempts = 0;
        let result = build_with_buffer_fallback(cpal::BufferSize::Fixed(256), |_| {
            attempts += 1;
            Err::<(), _>(attempts)
        });
        assert_eq!(result, Err(2));
        assert_eq!(attempts, 2);
    }
}
