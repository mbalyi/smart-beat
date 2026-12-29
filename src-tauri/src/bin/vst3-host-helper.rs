//! Smart Beat out-of-process plugin helper (#80).
//!
//! The VST3 half is vendored from the helper runtime of `vst3-host` 0.13.1
//! (`process_isolation::run_helper_process`, MIT — attribution in
//! `public/third-party-licenses.txt`) and extended here with CLAP hosting: a
//! `.clap` file takes the CLAP path (`clap_voice`), a `.vst3` bundle the VST3
//! path below.
//! Lifecycle commands use `vst3_host::process_isolation`; mapped audio uses
//! `audio::plugin_wire`, shared with the engine. Audio samples never enter JSON.
//!
//! ## Protocol
//!
//! Protocol v2: the first line must be `Hello`, anything else ends the process.
//! See [`CAPABILITIES`] for what is offered. A command this helper does not
//! know or cannot run is answered with `UnsupportedCommand`.
//!
//! Runs a single plugin in isolation from the audio engine. It is intentionally
//! a thin wrapper around the libraries' own (in-process) public APIs: every
//! command delegates to a real [`vst3_host::Plugin`] or a CLAP instance, so the
//! isolated path reuses exactly the same, verified plugin handling as the
//! non-isolated path — there is no separate implementation to drift out of sync.
//!
//! ## Threading (macOS)
//!
//! The main thread owns controller, lifecycle and native editor operations. A worker
//! reads commands and executes audio processing, forwarding all other commands to the
//! main event loop. This keeps controller calls serialized with native UI callbacks.
//! Other platforms process commands on the main stdin thread (GUI is unsupported).

#[path = "vst3-host-helper/clap_voice.rs"]
mod clap_voice;

use smart_beat_lib::audio::plugin_wire::{AudioCommand, Command, SharedAudio};

use std::io::{self, BufRead, Write};
use std::sync::{Arc, Mutex};

use vst3_host::{
    Plugin, Vst3Host,
    audio::AudioBuffers,
    process_isolation::{
        HostCommand, HostResponse, PROCESS_ISOLATION_CAP_HANDSHAKE,
        PROCESS_ISOLATION_CAP_NATIVE_GUI, PROCESS_ISOLATION_CAP_TYPED_ERRORS,
        PROCESS_ISOLATION_PROTOCOL_VERSION, ProtocolChannel,
    },
};

/// What `Hello` offers. Native editor windows exist on macOS only. The
/// library's shared-memory realtime transport is left out on purpose: audio
/// goes over our own mapping (`audio::plugin_wire`).
const CAPABILITIES: u32 = PROCESS_ISOLATION_CAP_HANDSHAKE
    | PROCESS_ISOLATION_CAP_TYPED_ERRORS
    | if cfg!(target_os = "macos") {
        PROCESS_ISOLATION_CAP_NATIVE_GUI
    } else {
        0
    };

/// The loaded plugin: VST3 holds the in-process instance, CLAP keeps its
/// main-thread state in `clap_voice` and only the audio processor is shared
/// (see that module).
enum Loaded {
    Vst3(Box<Plugin>),
    Clap,
}

/// Loaded plugin shared between the command worker and (on macOS) the UI main thread.
type SharedPlugin = Arc<Mutex<Option<Loaded>>>;

fn main() {
    // Before anything else — certainly before a plugin binary is loaded and can run its own
    // code — take the protocol channel away from stdout. A hosted plugin shares this
    // process's descriptors and third-party plugins do print; on the shared stdout a single
    // `printf` line would be read by the host as a response and desynchronise every later
    // command from its reply.
    let protocol = ProtocolChannel::claim();

    eprintln!("VST3 Host Helper Process Started");

    let plugin: SharedPlugin = Arc::new(Mutex::new(None));
    #[cfg(target_os = "macos")]
    {
        macos::run(plugin, protocol);
    }

    #[cfg(not(target_os = "macos"))]
    {
        // No UI run loop needed: process commands on this (main) thread directly.
        let mut protocol = protocol;
        let stdin = io::stdin();
        let mut sample_rate = 44100.0;
        let mut audio = None;
        let mut negotiated = false;
        for line in stdin.lock().lines() {
            let Some(command) = parse_line(
                line,
                &mut negotiated,
                &mut protocol,
                &plugin,
                &mut sample_rate,
                &mut audio,
            ) else {
                continue;
            };
            if matches!(command, HostCommand::Shutdown) {
                eprintln!("Shutting down helper process");
                break;
            }
            let response = handle(command, &plugin, &mut sample_rate);
            respond(&mut protocol, &response);
        }
    }
}

/// Audio messages are handled on the stdin worker; lifecycle commands still
/// go through the existing main-thread dispatcher for both plugin formats.
fn parse_line(
    line: io::Result<String>,
    negotiated: &mut bool,
    protocol: &mut ProtocolChannel,
    plugin: &SharedPlugin,
    sample_rate: &mut f64,
    audio: &mut Option<SharedAudio>,
) -> Option<HostCommand> {
    let line = match line {
        Ok(line) => line,
        Err(_) => return None,
    };
    if line.trim().is_empty() {
        return None;
    }
    let command = serde_json::from_str::<Command>(&line);
    if let Some(response) = handshake(command.as_ref().ok(), negotiated) {
        respond(protocol, &response);
        // A refused host gets nothing more: leave through the shutdown path.
        return (!*negotiated).then_some(HostCommand::Shutdown);
    }
    match command {
        Ok(Command::Host(command)) => Some(command),
        Ok(Command::Audio(command)) => {
            let response = match command {
                AudioCommand::AttachAudio { path, version } => {
                    match SharedAudio::open(&path, version) {
                        Ok(mapping) => {
                            *audio = Some(mapping);
                            HostResponse::Success {
                                message: "audio attached".into(),
                            }
                        }
                        Err(error) => err("AttachAudio", error),
                    }
                }
                AudioCommand::ProcessShared { frames } => {
                    process_shared(audio, frames, plugin, sample_rate)
                }
            };
            respond(protocol, &response);
            None
        }
        Err(_) => {
            respond(protocol, &rejection(&line));
            None
        }
    }
}

/// The mandatory version and capability exchange. Returns the reply when the
/// line is the handshake's to answer; `negotiated` stays false after a refusal.
fn handshake(command: Option<&Command>, negotiated: &mut bool) -> Option<HostResponse> {
    match command {
        Some(Command::Host(HostCommand::Hello {
            protocol_version,
            required_capabilities,
        })) => {
            let missing = required_capabilities & !CAPABILITIES;
            *negotiated = *protocol_version == PROCESS_ISOLATION_PROTOCOL_VERSION && missing == 0;
            Some(if *negotiated {
                HostResponse::Hello {
                    protocol_version: PROCESS_ISOLATION_PROTOCOL_VERSION,
                    capabilities: CAPABILITIES,
                }
            } else {
                HostResponse::Error {
                    message: format!(
                        "Plugin helper protocol mismatch: the host asked for version \
                         {protocol_version} with missing capabilities {missing:#x}, the helper \
                         speaks version {PROCESS_ISOLATION_PROTOCOL_VERSION}"
                    ),
                }
            })
        }
        Some(Command::Host(HostCommand::Shutdown)) => None,
        _ if *negotiated => None,
        _ => Some(HostResponse::Error {
            message: format!(
                "Plugin helper protocol mismatch: missing the version \
                 {PROCESS_ISOLATION_PROTOCOL_VERSION} handshake"
            ),
        }),
    }
}

/// The name of a command in its wire form (`"Name"` or `{"Name": {…}}`).
fn wire_name(value: serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(name) => Some(name),
        serde_json::Value::Object(map) if map.len() == 1 => map.keys().next().cloned(),
        _ => None,
    }
}

/// The reply to a line that is no command. `Command` is untagged, so its own
/// error never says why: ask the two enums it is made of.
fn rejection(line: &str) -> HostResponse {
    let errors = [
        serde_json::from_str::<HostCommand>(line).err(),
        serde_json::from_str::<AudioCommand>(line).err(),
    ];
    let fault = errors
        .iter()
        .flatten()
        .find(|e| !e.to_string().starts_with("unknown variant"));
    if let Some(error) = fault {
        return err("Invalid command", error);
    }
    match serde_json::from_str(line).ok().and_then(wire_name) {
        Some(command) => HostResponse::UnsupportedCommand {
            command,
            message: "The plugin helper does not know this command".to_string(),
        },
        None => err("Invalid command", "not a command"),
    }
}

/// Refuses a command the helper understands but does not carry out.
fn unsupported(command: &HostCommand, message: &str) -> HostResponse {
    HostResponse::UnsupportedCommand {
        command: serde_json::to_value(command)
            .ok()
            .and_then(wire_name)
            .unwrap_or_default(),
        message: message.to_string(),
    }
}

fn process_shared(
    audio: &mut Option<SharedAudio>,
    frames: usize,
    plugin: &SharedPlugin,
    rate: &mut f64,
) -> HostResponse {
    let Some(audio) = audio else {
        return err("ProcessShared", "Audio is not attached");
    };
    let (left, right) = match audio.read(false, frames) {
        Ok(input) => input,
        Err(error) => return err("ProcessShared", error),
    };
    // An instrument's notes for this block (ADR 0006), at their frames.
    let events = audio.read_events();
    if !events.is_empty() {
        match plugin.lock().unwrap().as_mut() {
            Some(Loaded::Vst3(p)) => {
                for (offset, bytes) in &events {
                    if let Some(event) = vst3_host::MidiEvent::from_midi_bytes(bytes) {
                        let _ = p.send_midi_event_at(event, *offset as i32);
                    }
                }
            }
            Some(Loaded::Clap) => clap_voice::queue_events(&events),
            None => {}
        }
    }
    match handle(
        HostCommand::Process {
            inputs: vec![left, right],
            frames: frames as u32,
        },
        plugin,
        rate,
    ) {
        HostResponse::AudioOutput { outputs, .. } => {
            let Some(left) = outputs.first() else {
                return err("ProcessShared", "No audio output");
            };
            let right = outputs.get(1).unwrap_or(left);
            if left.len() != frames || right.len() != frames {
                return err("ProcessShared", "Wrong output size");
            }
            match audio.write(true, left, right) {
                Ok(()) => HostResponse::Success {
                    message: "processed".into(),
                },
                Err(error) => err("ProcessShared", error),
            }
        }
        response => response,
    }
}

fn respond(protocol: &mut ProtocolChannel, response: &HostResponse) {
    if let Ok(json) = serde_json::to_string(response) {
        let _ = writeln!(protocol, "{}", json);
        let _ = protocol.flush();
    }
}

fn err<E: std::fmt::Display>(prefix: &str, e: E) -> HostResponse {
    HostResponse::Error {
        message: format!("{prefix}: {e}"),
    }
}

/// A full MIDI queue has its own reply: the helper is fine, the host may retry.
fn midi_err(prefix: &str, e: vst3_host::Error) -> HostResponse {
    match e {
        vst3_host::Error::MidiQueueFull => HostResponse::MidiQueueFull,
        other => err(prefix, other),
    }
}

/// A controller/lifecycle request to execute on the UI thread.
#[cfg(target_os = "macos")]
struct MainRequest {
    command: HostCommand,
    reply: std::sync::mpsc::Sender<HostResponse>,
}

/// Loads a VST3 plugin (extracted from `handle` so the CLAP path can
/// delegate a `.vst3` load over a CLAP plugin to it).
#[allow(clippy::too_many_arguments)]
fn load_vst3(
    plugin: &SharedPlugin,
    sample_rate: &mut f64,
    path: &str,
    sr: f64,
    block_size: u32,
    tempo: f64,
    time_sig_numerator: i32,
    time_sig_denominator: i32,
    class_id: Option<String>,
) -> HostResponse {
    *sample_rate = sr;
    let mut host = match Vst3Host::builder()
        .sample_rate(sr)
        .block_size(block_size as usize)
        .tempo(tempo)
        .time_signature(time_sig_numerator, time_sig_denominator)
        .build()
    {
        Ok(h) => h,
        Err(e) => return err("Failed to build host", e),
    };
    let loaded = match class_id {
        Some(class_id) => host.load_plugin_class(path, &class_id),
        None => host.load_plugin(path),
    };
    match loaded {
        Ok(p) => {
            let info = p.info().clone();
            let compatibility = p.class_compatibility().to_vec();
            let output_channels = p.output_channel_count() as i32;
            *plugin.lock().unwrap() = Some(Loaded::Vst3(Box::new(p)));
            HostResponse::PluginInfo {
                vendor: info.vendor,
                name: info.name,
                version: info.version,
                category: info.category,
                uid: info.uid,
                has_gui: info.has_gui,
                audio_inputs: info.audio_inputs as i32,
                audio_outputs: info.audio_outputs as i32,
                output_channels,
                has_midi_input: info.has_midi_input,
                has_midi_output: info.has_midi_output,
                compatibility,
            }
        }
        Err(e) => err("Failed to load plugin", e),
    }
}

/// Handles the command subset a CLAP plugin supports: lifecycle, stereo
/// audio, state and latency. Anything else is refused, never silent.
fn handle_clap(command: HostCommand, plugin: &SharedPlugin, sample_rate: &mut f64) -> HostResponse {
    match command {
        HostCommand::LoadPlugin {
            path,
            sample_rate: sr,
            block_size,
            tempo,
            time_sig_numerator,
            time_sig_denominator,
            class_id,
        } => {
            if !clap_voice::is_clap_path(&path) {
                // A VST3 load over a CLAP plugin: unload first, then load.
                clap_voice::unload();
                *plugin.lock().unwrap() = None;
                return load_vst3(
                    plugin,
                    sample_rate,
                    &path,
                    sr,
                    block_size,
                    tempo,
                    time_sig_numerator,
                    time_sig_denominator,
                    class_id,
                );
            }
            *sample_rate = sr;
            match clap_voice::load(&path, sr) {
                Ok(info) => {
                    *plugin.lock().unwrap() = Some(Loaded::Clap);
                    HostResponse::PluginInfo {
                        vendor: info.vendor,
                        name: info.name,
                        version: info.version,
                        category: info.category,
                        uid: info.uid,
                        has_gui: info.has_gui,
                        audio_inputs: info.audio_inputs,
                        audio_outputs: info.audio_outputs,
                        output_channels: info.output_channels,
                        has_midi_input: false,
                        has_midi_output: false,
                        compatibility: Vec::new(),
                    }
                }
                Err(e) => err("Failed to load plugin", e),
            }
        }
        HostCommand::UnloadPlugin => {
            clap_voice::unload();
            *plugin.lock().unwrap() = None;
            HostResponse::Success {
                message: "Plugin unloaded".to_string(),
            }
        }
        HostCommand::StartProcessing => match clap_voice::start() {
            Ok(()) => HostResponse::Success {
                message: "processing started".to_string(),
            },
            Err(e) => err("StartProcessing", e),
        },
        HostCommand::StopProcessing => match clap_voice::stop() {
            Ok(()) => HostResponse::Success {
                message: "processing stopped".to_string(),
            },
            Err(e) => err("StopProcessing", e),
        },
        HostCommand::ResetProcessing => match clap_voice::reset() {
            Ok(()) => HostResponse::Success {
                message: "processing reset".to_string(),
            },
            Err(e) => err("ResetProcessing", e),
        },
        HostCommand::Reconfigure {
            sample_rate: sr, ..
        } => match clap_voice::reconfigure(sr) {
            Ok(()) => {
                *sample_rate = sr;
                HostResponse::Success {
                    message: "reconfigured".to_string(),
                }
            }
            Err(e) => err("Reconfigure", e),
        },
        HostCommand::Process { inputs, frames } => match clap_voice::process(inputs, frames) {
            Ok(outputs) => HostResponse::AudioOutput {
                outputs,
                output_events: Vec::new(),
            },
            Err(e) => err("Process", e),
        },
        HostCommand::SaveState => match clap_voice::save_state() {
            Ok(data) => HostResponse::State { data },
            Err(e) => err("SaveState", e),
        },
        HostCommand::LoadState { data, .. } => match clap_voice::load_state(&data) {
            Ok(()) => HostResponse::Success {
                message: "state loaded".to_string(),
            },
            Err(e) => err("LoadState", e),
        },
        HostCommand::LatencySamples => HostResponse::LatencySamples {
            samples: clap_voice::latency_samples(),
        },
        HostCommand::TailSamples => HostResponse::TailSamples { samples: 0 },
        other => unsupported(&other, "This operation is only supported for VST3 plugins"),
    }
}

/// Why a command is refused whatever the plugin format, if it is.
fn refusal(command: &HostCommand) -> Option<&'static str> {
    match command {
        // The macOS main loop answers these before they get here.
        HostCommand::CreateGui
        | HostCommand::CloseGui
        | HostCommand::FocusGui
        | HostCommand::QueryGuiState
        | HostCommand::ServiceGui => Some("Plugin editors need the macOS helper window"),
        HostCommand::ResizeGui { .. } => Some("The editor window cannot be resized"),
        HostCommand::AttachRealtimeTransport { .. } | HostCommand::DetachRealtimeTransport => {
            Some("Plugin audio uses Smart Beat's own shared memory")
        }
        _ => None,
    }
}

/// Handle non-GUI commands against the shared plugin. The macOS main loop handles GUI commands.
fn handle(command: HostCommand, plugin: &SharedPlugin, sample_rate: &mut f64) -> HostResponse {
    if let Some(reason) = refusal(&command) {
        return unsupported(&command, reason);
    }
    // A `.clap` load, or any command for an already CLAP-loaded plugin, takes
    // the CLAP path. A `.vst3` load over a CLAP plugin unloads it first.
    let clap_load =
        matches!(&command, HostCommand::LoadPlugin { path, .. } if clap_voice::is_clap_path(path));
    let clap_loaded = matches!(plugin.lock().unwrap().as_ref(), Some(Loaded::Clap));
    if clap_load || clap_loaded {
        return handle_clap(command, plugin, sample_rate);
    }
    // Convenience: run a closure against the loaded plugin or report "no plugin".
    fn with<F: FnOnce(&mut Plugin) -> HostResponse>(p: &SharedPlugin, f: F) -> HostResponse {
        let mut guard = match p.lock() {
            Ok(g) => g,
            Err(_) => {
                return HostResponse::Error {
                    message: "plugin lock poisoned".to_string(),
                };
            }
        };
        match guard.as_mut() {
            Some(Loaded::Vst3(pl)) => f(pl),
            Some(Loaded::Clap) => HostResponse::Error {
                message: "This operation is not supported for CLAP plugins".to_string(),
            },
            None => HostResponse::Error {
                message: "No plugin loaded".to_string(),
            },
        }
    }

    match command {
        HostCommand::MidiControllerAssignments { direction } => {
            with(plugin, |p| match p.midi_controller_assignments(direction) {
                Ok(assignments) => HostResponse::MidiControllerAssignments { assignments },
                Err(e) => err("MidiControllerAssignments", e),
            })
        }
        HostCommand::SendMidiControllerAt {
            bus,
            channel,
            controller,
            value,
            sample_offset,
        } => with(plugin, |p| {
            match p.send_midi_controller_at(bus, channel, controller, value, sample_offset) {
                Ok(()) => HostResponse::Success {
                    message: "send_midi_controller_at".into(),
                },
                Err(e) => err("SendMidiControllerAt", e),
            }
        }),
        HostCommand::NotifyLiveMidiController {
            bus,
            channel,
            controller,
        } => with(plugin, |p| {
            match p.notify_live_midi_controller(bus, channel, controller) {
                Ok(accepted) => HostResponse::NotifyLiveMidiController { accepted },
                Err(e) => err("NotifyLiveMidiController", e),
            }
        }),
        HostCommand::SendLiveMidiEvent { event } => {
            with(plugin, |p| match p.send_live_midi_event(event) {
                Ok(()) => HostResponse::Success {
                    message: "send_live_midi_event".into(),
                },
                Err(e) => err("SendLiveMidiEvent", e),
            })
        }
        HostCommand::Keyswitches { bus, channel } => {
            with(plugin, |p| match p.keyswitches(bus, channel) {
                Ok(keyswitches) => HostResponse::Keyswitches { keyswitches },
                Err(e) => err("Keyswitches", e),
            })
        }
        HostCommand::SetTransportPosition { position } => {
            with(plugin, |p| match p.set_transport_position(position) {
                Ok(()) => HostResponse::Success {
                    message: "transport positioned".into(),
                },
                Err(e) => err("SetTransportPosition", e),
            })
        }
        HostCommand::TransportPosition => with(plugin, |p| match p.transport_position() {
            Ok(position) => HostResponse::TransportPosition { position },
            Err(e) => err("TransportPosition", e),
        }),
        HostCommand::SetTransportState { state } => {
            with(plugin, |p| match p.set_transport_state(state) {
                Ok(()) => HostResponse::Success {
                    message: "transport state set".into(),
                },
                Err(e) => err("SetTransportState", e),
            })
        }
        HostCommand::TransportState => with(plugin, |p| match p.transport_state() {
            Ok(state) => HostResponse::TransportState { state },
            Err(e) => err("TransportState", e),
        }),
        HostCommand::ContinuousTimeSamples => with(plugin, |p| match p.continuous_time_samples() {
            Ok(samples) => HostResponse::ContinuousTimeSamples { samples },
            Err(e) => err("ContinuousTimeSamples", e),
        }),
        HostCommand::SetRecording { recording } => {
            with(plugin, |p| match p.set_recording(recording) {
                Ok(()) => HostResponse::Success {
                    message: "recording state set".into(),
                },
                Err(e) => err("SetRecording", e),
            })
        }
        HostCommand::SetCycle { active, cycle } => {
            with(plugin, |p| match p.set_cycle(active, cycle) {
                Ok(()) => HostResponse::Success {
                    message: "cycle state set".into(),
                },
                Err(e) => err("SetCycle", e),
            })
        }
        HostCommand::SetBarPosition { bar_position_music } => {
            with(plugin, |p| match p.set_bar_position(bar_position_music) {
                Ok(()) => HostResponse::Success {
                    message: "bar position set".into(),
                },
                Err(e) => err("SetBarPosition", e),
            })
        }
        HostCommand::LoadPlugin {
            path,
            sample_rate: sr,
            block_size,
            tempo,
            time_sig_numerator,
            time_sig_denominator,
            class_id,
        } => load_vst3(
            plugin,
            sample_rate,
            &path,
            sr,
            block_size,
            tempo,
            time_sig_numerator,
            time_sig_denominator,
            class_id,
        ),
        HostCommand::UnloadPlugin => {
            *plugin.lock().unwrap() = None;
            HostResponse::Success {
                message: "Plugin unloaded".to_string(),
            }
        }
        HostCommand::StartProcessing => with(plugin, |p| match p.start_processing() {
            Ok(()) => HostResponse::Success {
                message: "processing started".to_string(),
            },
            Err(e) => err("StartProcessing", e),
        }),
        HostCommand::StopProcessing => with(plugin, |p| match p.stop_processing() {
            Ok(()) => HostResponse::Success {
                message: "processing stopped".to_string(),
            },
            Err(e) => err("StopProcessing", e),
        }),
        HostCommand::ResetProcessing => with(plugin, |p| match p.reset_processing() {
            Ok(()) => HostResponse::Success {
                message: "processing reset".to_string(),
            },
            Err(e) => err("ResetProcessing", e),
        }),
        HostCommand::Reconfigure {
            sample_rate: sr,
            block_size,
        } => with(plugin, |p| match p.reconfigure(sr, block_size as usize) {
            Ok(()) => {
                // Track the accepted rate so a post-crash reload uses it. Only on success:
                // a rejected reconfigure must not desync the tracked rate from the plugin.
                *sample_rate = sr;
                HostResponse::Success {
                    message: "reconfigured".to_string(),
                }
            }
            Err(e) => err("Reconfigure", e),
        }),
        HostCommand::SetProcessMode { mode } => with(plugin, |p| match p.set_process_mode(mode) {
            Ok(()) => HostResponse::Success {
                message: "process mode set".to_string(),
            },
            Err(e) => err("SetProcessMode", e),
        }),
        HostCommand::SetParameter { id, value } => {
            with(plugin, |p| match p.set_parameter(id, value) {
                Ok(()) => HostResponse::Success {
                    message: "parameter set".to_string(),
                },
                Err(e) => err("SetParameter", e),
            })
        }
        HostCommand::SetParameterAt { id, value, offset } => {
            with(plugin, |p| match p.set_parameter_at(id, value, offset) {
                Ok(()) => HostResponse::Success {
                    message: "parameter scheduled".to_string(),
                },
                Err(e) => err("SetParameterAt", e),
            })
        }
        HostCommand::SetParameterBatch { changes } => {
            with(plugin, |p| match p.set_parameter_batch(&changes) {
                Ok(()) => HostResponse::Success {
                    message: "parameter batch scheduled".to_string(),
                },
                Err(e) => err("SetParameterBatch", e),
            })
        }
        HostCommand::SetTempo { bpm } => with(plugin, |p| match p.set_tempo(bpm) {
            Ok(()) => HostResponse::Success {
                message: "tempo set".to_string(),
            },
            Err(e) => err("SetTempo", e),
        }),
        HostCommand::SetTimeSignature {
            numerator,
            denominator,
        } => with(plugin, |p| {
            match p.set_time_signature(numerator, denominator) {
                Ok(()) => HostResponse::Success {
                    message: "time signature set".to_string(),
                },
                Err(e) => err("SetTimeSignature", e),
            }
        }),
        HostCommand::SetPlaying { playing } => with(plugin, |p| match p.set_playing(playing) {
            Ok(()) => HostResponse::Success {
                message: "playing state set".to_string(),
            },
            Err(e) => err("SetPlaying", e),
        }),
        HostCommand::GetParameter { id } => with(plugin, |p| match p.get_parameter(id) {
            Ok(value) => HostResponse::ParameterValue { value },
            Err(e) => err("GetParameter", e),
        }),
        HostCommand::GetAllParameters => with(plugin, |p| match p.get_parameters() {
            Ok(params) => HostResponse::Parameters { params },
            Err(e) => err("GetAllParameters", e),
        }),
        HostCommand::FormatParameter { id, normalized } => {
            with(plugin, |p| match p.format_parameter(id, normalized) {
                Ok(value) => HostResponse::ParameterString { value },
                Err(e) => err("FormatParameter", e),
            })
        }
        HostCommand::SendMidi { event } => with(plugin, |p| match p.send_midi_event(event) {
            Ok(()) => HostResponse::Success {
                message: "midi sent".to_string(),
            },
            Err(e) => midi_err("SendMidi", e),
        }),
        HostCommand::SendMidiAt {
            event,
            sample_offset,
        } => with(plugin, |p| {
            match p.send_midi_event_at(event, sample_offset) {
                Ok(()) => HostResponse::Success {
                    message: "midi sent".to_string(),
                },
                Err(e) => midi_err("SendMidiAt", e),
            }
        }),
        HostCommand::SendMidiNoteTunedAt {
            channel,
            note,
            velocity,
            tuning_cents,
            sample_offset,
        } => with(plugin, |p| {
            let Some(ch) = vst3_host::MidiChannel::from_index(channel) else {
                return HostResponse::Error {
                    message: format!("SendMidiNoteTunedAt: invalid channel index {channel}"),
                };
            };
            match p.send_midi_note_tuned_at(note, velocity, ch, tuning_cents, sample_offset) {
                Ok(()) => HostResponse::Success {
                    message: "tuned midi note sent".to_string(),
                },
                Err(e) => midi_err("SendMidiNoteTunedAt", e),
            }
        }),
        HostCommand::SendPluginEvent { event } => {
            with(plugin, |p| match p.send_plugin_event(event) {
                Ok(()) => HostResponse::Success {
                    message: "plugin event sent".to_string(),
                },
                Err(e) => midi_err("SendPluginEvent", e),
            })
        }
        HostCommand::MidiPanic => with(plugin, |p| match p.midi_panic() {
            Ok(()) => HostResponse::Success {
                message: "MIDI panic queued".to_string(),
            },
            Err(e) => midi_err("MidiPanic", e),
        }),
        HostCommand::SetBusActive {
            media_type,
            direction,
            bus_index,
            active,
        } => with(plugin, |p| {
            match p.set_bus_active(media_type, direction, bus_index, active) {
                Ok(()) => HostResponse::Success {
                    message: "bus activation set".to_string(),
                },
                Err(e) => err("SetBusActive", e),
            }
        }),
        HostCommand::BusArrangements => with(plugin, |p| match p.bus_arrangements() {
            Ok(arrangements) => HostResponse::BusArrangements { arrangements },
            Err(e) => err("BusArrangements", e),
        }),
        HostCommand::SetBusArrangements { inputs, outputs } => with(plugin, |p| {
            match p.set_bus_arrangements(&inputs, &outputs) {
                Ok(()) => HostResponse::Success {
                    message: "bus arrangements set".to_string(),
                },
                Err(e) => err("SetBusArrangements", e),
            }
        }),
        HostCommand::GetUnits => with(plugin, |p| match p.get_units() {
            Ok(units) => HostResponse::Units { units },
            Err(e) => err("GetUnits", e),
        }),
        HostCommand::GetSelectedUnit => with(plugin, |p| match p.selected_unit() {
            Ok(unit_id) => HostResponse::SelectedUnit { unit_id },
            Err(e) => err("GetSelectedUnit", e),
        }),
        HostCommand::SelectUnit { unit_id } => with(plugin, |p| match p.select_unit(unit_id) {
            Ok(()) => HostResponse::Success {
                message: "unit selected".to_string(),
            },
            Err(e) => err("SelectUnit", e),
        }),
        HostCommand::ProgramPitchNames {
            program_list_id,
            program_index,
        } => with(plugin, |p| {
            match p.program_pitch_names(program_list_id, program_index) {
                Ok(names) => HostResponse::ProgramPitchNames { names },
                Err(e) => err("ProgramPitchNames", e),
            }
        }),
        HostCommand::GetProgramData {
            program_list_id,
            program_index,
        } => with(plugin, |p| {
            match p.get_program_data(program_list_id, program_index) {
                Ok(data) => HostResponse::OpaqueData {
                    supported: data.is_some(),
                    data: data.unwrap_or_default(),
                },
                Err(e) => err("GetProgramData", e),
            }
        }),
        HostCommand::SetProgramData {
            program_list_id,
            program_index,
            data,
        } => with(plugin, |p| {
            match p.set_program_data(program_list_id, program_index, &data) {
                Ok(()) => HostResponse::Success {
                    message: "program data restored".to_string(),
                },
                Err(e) => err("SetProgramData", e),
            }
        }),
        HostCommand::GetUnitData { unit_id } => with(plugin, |p| match p.get_unit_data(unit_id) {
            Ok(data) => HostResponse::OpaqueData {
                supported: data.is_some(),
                data: data.unwrap_or_default(),
            },
            Err(e) => err("GetUnitData", e),
        }),
        HostCommand::SetUnitData { unit_id, data } => {
            with(plugin, |p| match p.set_unit_data(unit_id, &data) {
                Ok(()) => HostResponse::Success {
                    message: "unit data restored".to_string(),
                },
                Err(e) => err("SetUnitData", e),
            })
        }
        HostCommand::BeginHostEdit { parameter_id } => {
            with(plugin, |p| match p.begin_host_edit(parameter_id) {
                Ok(()) => HostResponse::Success {
                    message: "host edit begun".to_string(),
                },
                Err(e) => err("BeginHostEdit", e),
            })
        }
        HostCommand::EndHostEdit { parameter_id } => {
            with(plugin, |p| match p.end_host_edit(parameter_id) {
                Ok(()) => HostResponse::Success {
                    message: "host edit ended".to_string(),
                },
                Err(e) => err("EndHostEdit", e),
            })
        }
        HostCommand::SendMidiLearn {
            bus,
            channel,
            controller,
        } => with(plugin, |p| {
            match p.send_midi_learn(bus, channel, controller) {
                Ok(()) => HostResponse::Success {
                    message: "MIDI learn notified".to_string(),
                },
                Err(e) => err("SendMidiLearn", e),
            }
        }),
        HostCommand::SetAutomationState { state } => {
            with(plugin, |p| match p.set_automation_state(state) {
                Ok(()) => HostResponse::Success {
                    message: "automation state set".to_string(),
                },
                Err(e) => err("SetAutomationState", e),
            })
        }
        HostCommand::RemapParameterId {
            old_plugin_uid,
            old_param_id,
        } => with(plugin, |p| {
            match p.remap_parameter_id(&old_plugin_uid, old_param_id) {
                Ok(id) => HostResponse::RemappedParameter { id },
                Err(e) => err("RemapParameterId", e),
            }
        }),
        HostCommand::LatencySamples => with(plugin, |p| HostResponse::LatencySamples {
            samples: p.latency_samples(),
        }),
        HostCommand::TailSamples => with(plugin, |p| HostResponse::TailSamples {
            samples: p.tail_samples(),
        }),
        HostCommand::MidiCcToParameter { bus, channel, cc } => {
            with(plugin, |p| HostResponse::MidiParameterMapping {
                id: p.midi_cc_to_parameter(bus, channel, cc),
            })
        }
        HostCommand::Process { inputs, frames } => {
            let sr = *sample_rate;
            with(plugin, |p| {
                // Live channel count (sums getBusInfo across output buses), so a negotiated
                // non-stereo arrangement (mono, 5.1, …) marshals all its channels back.
                let out_channels = p.output_channel_count().max(1);
                let mut buffers = AudioBuffers {
                    inputs,
                    outputs: vec![vec![0.0; frames as usize]; out_channels],
                    sample_rate: sr,
                    block_size: frames as usize,
                };
                match p.process_audio(&mut buffers) {
                    Ok(()) => HostResponse::AudioOutput {
                        outputs: buffers.outputs,
                        output_events: p.take_output_events(),
                    },
                    Err(e) => err("Process", e),
                }
            })
        }
        HostCommand::ProcessBuses {
            inputs,
            outputs,
            frames,
        } => {
            if inputs.len() > 256
                || outputs.len() > 256
                || frames as usize > (1 << 20)
                || outputs.iter().any(|bus| bus.channel_count > 256)
            {
                return HostResponse::Error {
                    message: "ProcessBuses: bus shape exceeds wire limits".to_string(),
                };
            }
            let sr = *sample_rate;
            with(plugin, |p| {
                let mut buffers = vst3_host::BusAudioBuffers {
                    inputs,
                    outputs: outputs
                        .iter()
                        .map(|config| {
                            vst3_host::AudioBusBuffer::new(
                                config.channel_count,
                                frames as usize,
                                config.active,
                            )
                        })
                        .collect(),
                    sample_rate: sr,
                    block_size: frames as usize,
                };
                match p.process_bus_audio(&mut buffers) {
                    Ok(()) => HostResponse::BusAudioOutput {
                        outputs: buffers.outputs,
                        output_events: p.take_output_events(),
                    },
                    Err(e) => err("ProcessBuses", e),
                }
            })
        }
        HostCommand::AudioBusLayout => with(plugin, |p| match p.audio_bus_layout() {
            Ok(layout) => HostResponse::AudioBusLayout { layout },
            Err(e) => err("AudioBusLayout", e),
        }),
        HostCommand::SaveState => with(plugin, |p| match p.save_state() {
            Ok(data) => HostResponse::State { data },
            Err(e) => err("SaveState", e),
        }),
        HostCommand::LoadState { data, context } => with(plugin, |p| {
            match p.load_state_with_context(&data, &context) {
                Ok(()) => HostResponse::Success {
                    message: "state restored".to_string(),
                },
                Err(e) => err("LoadState", e),
            }
        }),
        HostCommand::NoteOn {
            channel,
            note,
            velocity,
            sample_offset,
            tuning_cents,
        } => with(plugin, |p| {
            let Some(ch) = vst3_host::MidiChannel::from_index(channel) else {
                return HostResponse::Error {
                    message: format!("NoteOn: invalid channel index {channel}"),
                };
            };
            // The in-process plugin allocates the per-voice NoteId; return its raw id.
            match p.note_on_tuned_at(ch, note, velocity, tuning_cents, sample_offset) {
                Ok(id) => HostResponse::NoteStarted { note_id: id.raw() },
                Err(e) => midi_err("NoteOn", e),
            }
        }),
        HostCommand::NoteOff {
            note_id,
            sample_offset,
        } => with(plugin, |p| {
            match p.note_off_at(vst3_host::NoteId::from_raw(note_id), sample_offset) {
                Ok(()) => HostResponse::Success {
                    message: "note off".to_string(),
                },
                Err(e) => midi_err("NoteOff", e),
            }
        }),
        HostCommand::SendNoteExpression {
            note_id,
            kind,
            value,
            sample_offset,
        } => with(plugin, |p| {
            match p.send_note_expression_at(
                vst3_host::NoteId::from_raw(note_id),
                kind,
                value,
                sample_offset,
            ) {
                Ok(()) => HostResponse::Success {
                    message: "note expression sent".to_string(),
                },
                Err(e) => midi_err("SendNoteExpression", e),
            }
        }),
        // Note: the public API enumerates bus 0 / channel 0 (the conventional MPE bus); the
        // bus/channel carried by the command is currently always (0, 0) from the client.
        HostCommand::NoteExpressions { bus: _, channel: _ } => {
            with(plugin, |p| match p.note_expressions() {
                Ok(expressions) => HostResponse::NoteExpressions { expressions },
                Err(e) => err("NoteExpressions", e),
            })
        }
        HostCommand::SelectProgram {
            unit_id,
            program_index,
        } => with(plugin, |p| match p.select_program(unit_id, program_index) {
            Ok(()) => HostResponse::Success {
                message: "program selected".to_string(),
            },
            Err(e) => err("SelectProgram", e),
        }),
        HostCommand::TakeParameterEdits => with(plugin, |p| HostResponse::ParameterEdits {
            edits: p.take_parameter_edits(),
        }),
        HostCommand::TakeParameterChanges => with(plugin, |p| HostResponse::ParameterChanges {
            changes: p.get_parameter_changes(),
        }),
        HostCommand::TakeHostNotifications => with(plugin, |p| HostResponse::HostNotifications {
            notifications: p.take_host_notifications(),
        }),
        HostCommand::TakeDataExchangeBlocks => with(plugin, |p| HostResponse::DataExchangeBlocks {
            blocks: p.take_data_exchange_blocks(),
        }),
        HostCommand::ExecuteContextMenuItem { menu_id, item_id } => with(plugin, |p| {
            match p.execute_context_menu_item(menu_id, item_id) {
                Ok(()) => HostResponse::Success {
                    message: "context-menu item executed".to_string(),
                },
                Err(error) => err("ExecuteContextMenuItem", error),
            }
        }),
        HostCommand::DismissContextMenu { menu_id } => {
            with(plugin, |p| match p.dismiss_context_menu(menu_id) {
                Ok(()) => HostResponse::Success {
                    message: "context menu dismissed".to_string(),
                },
                Err(error) => err("DismissContextMenu", error),
            })
        }
        HostCommand::TakeRestartFlags => with(plugin, |p| HostResponse::RestartFlags {
            bits: p.take_restart_flags().bits(),
        }),
        HostCommand::ServiceHostRequests => with(plugin, |p| match p.service_host_requests() {
            Ok(flags) => HostResponse::RestartFlags { bits: flags.bits() },
            Err(error) => err("ServiceHostRequests", error),
        }),
        HostCommand::Shutdown => HostResponse::Success {
            message: "shutting down".to_string(),
        },
        // `HostCommand` is non-exhaustive (`Hello` is answered in `parse_line`).
        other => unsupported(&other, "The plugin helper does not support this command"),
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use objc2::rc::Retained;
    use objc2::{MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSApplication, NSApplicationActivationPolicy, NSBackingStoreType, NSEventMask, NSView,
        NSWindow, NSWindowStyleMask,
    };
    use objc2_foundation::{NSDate, NSDefaultRunLoopMode, NSPoint, NSRect, NSSize, NSString};
    use std::sync::mpsc;

    /// Entry point on macOS: spawn the stdin/command worker, then run the UI event pump on
    /// this (main) thread. The already-claimed protocol channel moves to the worker, which is
    /// the only thread that writes responses.
    pub fn run(plugin: SharedPlugin, mut protocol: ProtocolChannel) {
        let (control_tx, control_rx) = mpsc::sync_channel::<MainRequest>(1);
        let (shutdown_tx, shutdown_rx) = mpsc::channel::<()>();

        // Worker: read stdin, process audio, and delegate controls to the main loop.
        let worker = {
            let plugin = plugin.clone();
            std::thread::spawn(move || {
                let stdin = io::stdin();
                let mut sample_rate = 44100.0;
                let mut audio = None;
                let mut negotiated = false;
                for line in stdin.lock().lines() {
                    let Some(command) = parse_line(
                        line,
                        &mut negotiated,
                        &mut protocol,
                        &plugin,
                        &mut sample_rate,
                        &mut audio,
                    ) else {
                        continue;
                    };
                    if matches!(command, HostCommand::Shutdown) {
                        eprintln!("Shutting down helper process");
                        let _ = shutdown_tx.send(());
                        break;
                    }
                    let requested_sample_rate = match &command {
                        HostCommand::LoadPlugin { sample_rate, .. }
                        | HostCommand::Reconfigure { sample_rate, .. } => Some(*sample_rate),
                        _ => None,
                    };
                    let response = if matches!(
                        command,
                        HostCommand::Process { .. } | HostCommand::ProcessBuses { .. }
                    ) {
                        handle(command, &plugin, &mut sample_rate)
                    } else {
                        let (reply, response) = mpsc::channel();
                        if control_tx.send(MainRequest { command, reply }).is_err() {
                            break;
                        }
                        match response.recv() {
                            Ok(response) => response,
                            Err(_) => break,
                        }
                    };
                    if !matches!(response, HostResponse::Error { .. })
                        && let Some(sr) = requested_sample_rate
                    {
                        sample_rate = sr;
                    }
                    respond(&mut protocol, &response);
                }
                // stdin closed → ask the main loop to exit too.
                let _ = shutdown_tx.send(());
            })
        };

        run_event_loop(&plugin, &control_rx, &shutdown_rx);
        let _ = worker.join();
    }

    /// The main-thread native event pump. Interleaves AppKit event dispatch with polling
    /// the control-request and shutdown channels.
    fn run_event_loop(
        plugin: &SharedPlugin,
        control_rx: &mpsc::Receiver<MainRequest>,
        shutdown_rx: &mpsc::Receiver<()>,
    ) {
        let mtm = MainThreadMarker::new().expect("helper UI loop must run on the main thread");
        let app = NSApplication::sharedApplication(mtm);
        // Accessory: no Dock icon / menu bar for the (usually headless) helper.
        app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
        app.finishLaunching();

        let mut window: Option<Retained<NSWindow>> = None;
        let mut sample_rate = 44100.0;

        loop {
            if shutdown_rx.try_recv().is_ok() {
                break;
            }

            // Bounded dispatch leaves time for native events. UI/controller calls and native
            // editor callbacks now share this thread; the worker only enters process().
            for _ in 0..32 {
                let Ok(req) = control_rx.try_recv() else {
                    break;
                };
                let response = match req.command {
                    HostCommand::CreateGui => {
                        // A second view cannot be attached to an open editor.
                        close_editor_window(plugin, window.take());
                        let opened = if is_clap(plugin) {
                            open_clap_editor_window(mtm, &app)
                        } else {
                            open_editor_window(plugin, mtm, &app)
                        };
                        match opened {
                            Ok((w, width, height)) => {
                                window = Some(w);
                                HostResponse::GuiCreated { width, height }
                            }
                            Err(e) => HostResponse::Error { message: e },
                        }
                    }
                    HostCommand::CloseGui => {
                        close_editor_window(plugin, window.take());
                        HostResponse::Success {
                            message: "editor closed".into(),
                        }
                    }
                    HostCommand::FocusGui => match window.as_deref().filter(|w| is_open(w)) {
                        Some(w) => {
                            w.makeKeyAndOrderFront(None);
                            app.activate();
                            HostResponse::Success {
                                message: "editor focused".into(),
                            }
                        }
                        None => HostResponse::Error {
                            message: "Plugin editor is not open".into(),
                        },
                    },
                    // Native events are pumped below on every turn: servicing is just a look.
                    HostCommand::QueryGuiState | HostCommand::ServiceGui => {
                        gui_state(window.as_deref())
                    }
                    command => {
                        if matches!(
                            command,
                            HostCommand::LoadPlugin { .. } | HostCommand::UnloadPlugin
                        ) {
                            close_editor_window(plugin, window.take());
                        }
                        handle(command, plugin, &mut sample_rate)
                    }
                };
                let _ = req.reply.send(response);
            }

            // Pump native events, waking at least every 20 ms to re-check the channels.
            let until = NSDate::dateWithTimeIntervalSinceNow(0.02);
            while let Some(event) = unsafe {
                app.nextEventMatchingMask_untilDate_inMode_dequeue(
                    NSEventMask::Any,
                    Some(&until),
                    NSDefaultRunLoopMode,
                    true,
                )
            } {
                app.sendEvent(&event);
            }
        }

        close_editor_window(plugin, window.take());
    }

    /// Whether the editor window is still on screen or in the Dock (not closed by the user).
    fn is_open(window: &NSWindow) -> bool {
        window.isVisible() || window.isMiniaturized()
    }

    /// The reply to `QueryGuiState`. A window that exists but is not open was
    /// closed with its title-bar button.
    fn gui_state(window: Option<&NSWindow>) -> HostResponse {
        let open = window.filter(|w| is_open(w));
        let size = open.and_then(|w| w.contentView()).map(|v| v.frame().size);
        HostResponse::GuiState {
            is_open: open.is_some(),
            closed_by_user: window.is_some() && open.is_none(),
            width: size.map_or(0, |s| s.width as i32),
            height: size.map_or(0, |s| s.height as i32),
            can_resize: false,
        }
    }

    /// Whether the loaded plugin (if any) is a CLAP plugin.
    fn is_clap(plugin: &SharedPlugin) -> bool {
        matches!(plugin.lock().unwrap().as_ref(), Some(Loaded::Clap))
    }

    /// Create a top-level window owned by this (helper) process and attach the plugin's
    /// editor into it. Returns the window plus its content size.
    fn open_editor_window(
        plugin: &SharedPlugin,
        mtm: MainThreadMarker,
        app: &NSApplication,
    ) -> std::result::Result<(Retained<NSWindow>, i32, i32), String> {
        let mut guard = plugin
            .lock()
            .map_err(|_| "plugin lock poisoned".to_string())?;
        let p = match guard.as_mut() {
            Some(Loaded::Vst3(p)) => p,
            _ => return Err("No VST3 plugin loaded".to_string()),
        };
        if !p.has_editor() {
            return Err("Plugin does not have a GUI editor".to_string());
        }

        let (width, height) = p.get_editor_size().unwrap_or((800, 600));
        let title = format!("{} - VST3", p.info().name);

        let frame = NSRect::new(
            NSPoint::new(120.0, 120.0),
            NSSize::new(width as f64, height as f64),
        );
        let style = NSWindowStyleMask::Titled
            | NSWindowStyleMask::Closable
            | NSWindowStyleMask::Miniaturizable;
        // SAFETY: standard AppKit window/view construction on the main thread.
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                frame,
                style,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        // We own the window's lifetime via `Retained`; opt out of release-on-close to avoid
        // a double-free when the editor window is closed.
        // SAFETY: standard AppKit setter on the main thread.
        unsafe { window.setReleasedWhenClosed(false) };
        window.setTitle(&NSString::from_str(&title));

        let container = NSView::initWithFrame(
            NSView::alloc(mtm),
            NSRect::new(NSPoint::new(0.0, 0.0), frame.size),
        );
        if let Some(content) = window.contentView() {
            content.addSubview(&container);
        }

        // SAFETY: `container` is a live NSView held by the window this function returns, which
        // the helper keeps alive until it closes the editor.
        let handle = unsafe {
            vst3_host::WindowHandle::from_nsview(
                Retained::as_ptr(&container) as *mut std::ffi::c_void
            )
        };
        p.open_editor(handle).map_err(|e| e.to_string())?;

        window.setContentSize(frame.size);
        window.center();
        window.makeKeyAndOrderFront(None);
        // Bring the helper forward so the editor is usable.
        app.activate();

        Ok((window, width, height))
    }

    /// Create a top-level window for a CLAP editor and attach the plugin's
    /// view into it. Mirrors `open_editor_window` for the CLAP path.
    fn open_clap_editor_window(
        mtm: MainThreadMarker,
        app: &NSApplication,
    ) -> std::result::Result<(Retained<NSWindow>, i32, i32), String> {
        if !super::clap_voice::has_editor() {
            return Err("Plugin does not have a GUI editor".to_string());
        }
        let (width, height) = super::clap_voice::editor_size()
            .map(|(w, h)| (w as i32, h as i32))
            .unwrap_or((800, 600));

        let frame = NSRect::new(
            NSPoint::new(120.0, 120.0),
            NSSize::new(width as f64, height as f64),
        );
        let style = NSWindowStyleMask::Titled
            | NSWindowStyleMask::Closable
            | NSWindowStyleMask::Miniaturizable;
        // SAFETY: standard AppKit window/view construction on the main thread.
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                frame,
                style,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        // SAFETY: standard AppKit setter on the main thread.
        unsafe { window.setReleasedWhenClosed(false) };
        window.setTitle(&NSString::from_str("CLAP plugin"));

        let container = NSView::initWithFrame(
            NSView::alloc(mtm),
            NSRect::new(NSPoint::new(0.0, 0.0), frame.size),
        );
        if let Some(content) = window.contentView() {
            content.addSubview(&container);
        }

        // SAFETY: `container` is a live NSView held by the window this function
        // returns, which the helper keeps alive until it closes the editor.
        let parent = Retained::as_ptr(&container) as *mut std::ffi::c_void;
        if let Err(e) = unsafe { super::clap_voice::open_editor(parent) } {
            window.close();
            return Err(e);
        }

        window.setContentSize(frame.size);
        window.center();
        window.makeKeyAndOrderFront(None);
        app.activate();

        Ok((window, width, height))
    }

    fn close_editor_window(plugin: &SharedPlugin, window: Option<Retained<NSWindow>>) {
        super::clap_voice::close_editor();
        if let Ok(mut guard) = plugin.lock()
            && let Some(Loaded::Vst3(p)) = guard.as_mut()
        {
            let _ = p.close_editor();
        }
        if let Some(w) = window {
            w.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hello(version: u32, required: u32) -> Command {
        Command::Host(HostCommand::Hello {
            protocol_version: version,
            required_capabilities: required,
        })
    }

    #[test]
    fn handshake_accepts_what_the_library_host_requires() {
        let mut negotiated = false;
        let command = hello(
            PROCESS_ISOLATION_PROTOCOL_VERSION,
            vst3_host::process_isolation::PROCESS_ISOLATION_REQUIRED_CAPABILITIES,
        );
        let reply = handshake(Some(&command), &mut negotiated);
        assert!(negotiated);
        assert!(matches!(
            reply,
            Some(HostResponse::Hello { protocol_version: 2, capabilities }) if capabilities == CAPABILITIES
        ));
        // Later commands pass through, and so do unreadable lines.
        let next = Command::Host(HostCommand::LatencySamples);
        assert!(handshake(Some(&next), &mut negotiated).is_none());
        assert!(handshake(None, &mut negotiated).is_none());
    }

    #[test]
    fn handshake_refuses_hosts_that_skip_or_mismatch_it() {
        use vst3_host::process_isolation::PROCESS_ISOLATION_CAP_REALTIME_IPC;
        let attach = Command::Audio(AudioCommand::AttachAudio {
            path: "audio".into(),
            version: 2,
        });
        for command in [
            Some(Command::Host(HostCommand::LatencySamples)),
            Some(attach),
            Some(hello(1, 0)),
            Some(hello(
                PROCESS_ISOLATION_PROTOCOL_VERSION,
                PROCESS_ISOLATION_CAP_REALTIME_IPC,
            )),
            None,
        ] {
            let mut negotiated = false;
            let reply = handshake(command.as_ref(), &mut negotiated);
            assert!(matches!(reply, Some(HostResponse::Error { .. })));
            assert!(!negotiated);
        }
        let shutdown = Command::Host(HostCommand::Shutdown);
        assert!(handshake(Some(&shutdown), &mut false).is_none());
    }

    #[test]
    fn unknown_and_unsupported_commands_are_typed_refusals() {
        for line in [r#""FromTheFuture""#, r#"{"FromTheFuture":{"x":1}}"#] {
            assert!(matches!(
                rejection(line),
                HostResponse::UnsupportedCommand { command, .. } if command == "FromTheFuture"
            ));
        }
        for line in [r#"{"ProcessShared":{}}"#, r#"{"SetTempo":{}}"#, "{"] {
            assert!(matches!(rejection(line), HostResponse::Error { .. }));
        }
        let plugin: SharedPlugin = Arc::new(Mutex::new(Some(Loaded::Clap)));
        for (command, name) in [
            (
                HostCommand::DetachRealtimeTransport,
                "DetachRealtimeTransport",
            ),
            (HostCommand::MidiPanic, "MidiPanic"),
            (HostCommand::TransportState, "TransportState"),
        ] {
            assert!(matches!(
                handle(command, &plugin, &mut 48_000.0),
                HostResponse::UnsupportedCommand { command, .. } if command == name
            ));
        }
    }
}
