//! Smart Beat desktop core: native window, menu bar, file access and IPC commands.

pub mod audio;
pub mod audio_lanes;
pub mod cloud;
pub mod cloud_commands;
pub mod cloud_folder;
mod commands;
pub mod crash_reports;
pub mod crash_scrub;
pub mod default_app;
#[cfg(test)]
mod dotenv;
pub mod error;
pub mod favourites;
pub mod features;
pub mod feedback;
pub mod hotspot;
pub mod lane_transcription;
pub mod m4a;
pub mod menu;
pub mod menu_state;
pub mod midi;
pub mod midi_lanes;
pub mod mixer;
pub mod open_file;
pub mod pdf;
pub mod practice;
pub mod practice_network;
pub mod practice_signal;
pub mod project;
pub mod quit_guard;
pub mod recent;
pub mod recording;
pub mod samples;
pub mod score_file;
pub mod score_write;
pub mod separation;
pub mod startup;
pub mod stems;
pub mod telemetry;
pub mod transcription;
pub mod zoom;

pub use commands::AppInfo;
use tauri::{Builder, Manager, Runtime};

/// Folder (inside the app data folder) that holds per-song mixer settings.
const MIXER_DIR: &str = "mixer";
/// Folder (inside the app data folder) of the user's sound library.
const LIBRARY_DIR: &str = "library";

/// Registers plugins, state, commands and menu handling on `builder`.
///
/// Shared by [`run`] and the integration tests, which pass Tauri's mock runtime.
/// Tests can manage their own [`mixer::MixerStore`] (e.g. in a temp folder)
/// before calling this; otherwise it is stored in the app data folder.
pub fn setup<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(zoom::ZoomState::default())
        .manage(quit_guard::QuitGuard::default())
        .manage(menu_state::MenuStateStore::default())
        .manage(transcription::Dropped::default())
        .manage(open_file::PendingOpen::default())
        .manage(open_file::PendingBundles::default())
        .manage(recording::muscriptor_model::DownloadRun::default())
        .manage(recording::RecordingRun::default())
        .manage(practice::PracticeState::default())
        .manage(hotspot::HotspotState::default())
        .manage(practice_signal::SignalState::default())
        .manage(stems::StemsRun::default())
        .manage(stems::umx_model::DownloadRun::default())
        .manage(feedback::Feedback::new(feedback::ENDPOINT))
        .setup(|app| {
            if app.try_state::<mixer::MixerStore>().is_none() {
                let dir = app.path().app_data_dir()?.join(MIXER_DIR);
                app.manage(mixer::MixerStore::new(dir));
            }
            if app.try_state::<stems::StemStore>().is_none() {
                app.manage(stems::StemStore::new(
                    app.path().app_data_dir()?.join("stems"),
                ));
            }
            if app.try_state::<audio::AudioState>().is_none() {
                let dir = app.path().app_data_dir()?.join(LIBRARY_DIR);
                app.manage(audio::AudioState::new(dir));
            }
            if app.try_state::<midi::MidiState>().is_none() {
                app.manage(midi::MidiState::new(
                    app.path().app_data_dir()?.join("midi"),
                ));
            }
            app.state::<midi::MidiState>().start(app.handle());
            if app.try_state::<transcription::Running>().is_none() {
                app.manage(transcription::Running::default());
            }
            recent::ensure_store(app.handle())?;
            favourites::ensure_store(app.handle())?;
            if app.try_state::<cloud_commands::CloudState>().is_none() {
                app.manage(cloud_commands::CloudState::new(
                    app.path().app_data_dir()?.join("pending"),
                ));
            }
            if app.try_state::<samples::SamplesState>().is_none() {
                app.manage(samples::SamplesState::new(
                    app.path().app_data_dir()?.join("samples"),
                ));
            }
            if app.try_state::<cloud_folder::CloudFolderStore>().is_none() {
                app.manage(cloud_folder::CloudFolderStore::new(
                    app.path().app_data_dir()?,
                ));
            }
            if app
                .try_state::<std::sync::Arc<telemetry::Telemetry>>()
                .is_none()
            {
                let dir = app.path().app_data_dir()?;
                let version = app.package_info().version.to_string();
                app.manage(std::sync::Arc::new(telemetry::Telemetry::new(
                    dir,
                    telemetry::ENDPOINT,
                    &version,
                )));
            }
            // Crash reports (docs/crash-reports.md): on unless the user switched them off, and
            // nothing starts unless this build has an address.
            if app
                .try_state::<std::sync::Arc<crash_reports::CrashReports>>()
                .is_none()
            {
                app.manage(std::sync::Arc::new(crash_reports::CrashReports::new(
                    app.path().app_data_dir()?,
                    crash_reports::DSN,
                    &app.package_info().version.to_string(),
                )));
            }
            if let Some(reports) = app.try_state::<std::sync::Arc<crash_reports::CrashReports>>() {
                reports.start_if_enabled();
            }
            // Counters of an earlier session go out now, not when the page first tracks.
            if let Some(t) = app.try_state::<std::sync::Arc<telemetry::Telemetry>>() {
                t.flush_at_launch();
                // Panics are counted by area and sent at once (docs/analytics.md). Installed
                // once per process; the tests' counters have no endpoint, so they record nothing.
                telemetry::install_panic_hook(std::sync::Arc::clone(&t));
            }
            startup::show_later(app.handle());
            Ok(())
        })
        .on_page_load(startup::on_page_load)
        .on_window_event(|window, event| {
            // Closing the main window quits: unsaved tabs are asked about first (#280).
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && window.label() == menu::MAIN_WINDOW
                && quit_guard::on_close_requested(window.app_handle())
            {
                api.prevent_close();
            }
            // Import from Audio reads only files the user dropped (src/transcription.rs).
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                window.state::<transcription::Dropped>().record(paths);
            }
            // The last window is gone (the process may stay alive on macOS): send the counters.
            if matches!(event, tauri::WindowEvent::Destroyed)
                && window.app_handle().webview_windows().is_empty()
            {
                flush_on_quit(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            quit_guard::arm_quit_guard,
            quit_guard::allow_quit,
            quit_guard::confirm_quit,
            commands::menu_shortcuts,
            commands::read_score_file,
            open_file::take_pending_open_files,
            open_file::take_pending_stem_bundles,
            default_app::midi_default_app,
            default_app::make_midi_default_app,
            commands::score_file_stamp,
            commands::write_score_file,
            commands::get_cloud_folder,
            commands::set_cloud_folder,
            commands::detect_cloud_folders,
            commands::list_cloud_scores,
            practice::practice_host,
            practice::practice_join,
            practice::practice_send,
            practice::practice_kick,
            practice::practice_leave,
            hotspot::practice_network_support,
            hotspot::practice_network_start,
            hotspot::practice_network_stop,
            practice_signal::practice_signal_available,
            practice_signal::practice_signal_create,
            practice_signal::practice_signal_join,
            practice_signal::practice_signal_send,
            practice_signal::practice_signal_kick,
            practice_signal::practice_signal_leave,
            commands::list_cloud_stems,
            commands::stems_cloud_save_path,
            cloud_commands::cloud_accounts,
            cloud_commands::cloud_connect,
            cloud_commands::cloud_cancel_connect,
            cloud_commands::cloud_disconnect,
            cloud_commands::cloud_list,
            cloud_commands::cloud_list_stems,
            cloud_commands::cloud_share,
            cloud_commands::cloud_read,
            cloud_commands::cloud_item_name,
            cloud_commands::cloud_save,
            cloud_commands::cloud_create,
            cloud_commands::cloud_embed_project,
            cloud_commands::cloud_project_settings,
            cloud_commands::cloud_pending,
            cloud_commands::cloud_flush,
            cloud_commands::cloud_discard_pending,
            commands::export_m4a,
            commands::export_pdf,
            commands::load_mixer_settings,
            commands::save_mixer_settings,
            commands::read_project_settings,
            commands::write_project_settings,
            commands::load_recent_files,
            commands::load_recent_entries,
            commands::load_favourites,
            commands::set_favourite,
            commands::add_recent_file,
            commands::remove_recent_file,
            commands::clear_recent_files,
            transcription::read_transcription_audio,
            transcription::transcribe_audio,
            transcription::cancel_transcription,
            recording::transcribe_recording,
            lane_transcription::transcribe_lane,
            recording::muscriptor_model::muscriptor_status,
            recording::muscriptor_model::accept_muscriptor_terms,
            recording::muscriptor_model::download_muscriptor_model,
            recording::muscriptor_model::cancel_muscriptor_download,
            recording::muscriptor_model::delete_muscriptor_model,
            recording::cancel_recording_transcription,
            stems::stems_separate,
            stems::stems_cancel,
            stems::stems_list,
            stems::stems_touch,
            stems::stems_pin,
            stems::bundle::stems_save_bundle,
            stems::export::stems_export_mixed,
            stems::export::stems_export_batch,
            stems::export::stems_audio_source,
            stems::bundle::stems_open_bundle,
            stems::cloud::stems_cloud_save,
            stems::cloud::stems_cloud_open,
            stems::bundle::stems_bundle_state,
            stems::bundle::stems_estimate_bundle,
            stems::stems_cache_info,
            stems::stems_delete,
            stems::stems_clear,
            stems::stems_read,
            stems::stems_render_mix,
            stems::tempo::stems_detect_tempo,
            stems::umx_model::umx_model_status,
            stems::umx_model::umx_model_accept_terms,
            stems::umx_model::umx_model_download,
            stems::umx_model::umx_model_cancel,
            stems::umx_model::umx_model_remove,
            stems::models::stem_model_status,
            stems::models::stem_model_accept_terms,
            stems::models::stem_model_download,
            stems::models::stem_model_cancel,
            stems::models::stem_model_remove,
            recording::piano_model::piano_model_status,
            recording::piano_model::download_piano_model,
            recording::piano_model::piano_model_remove,
            commands::update_menu_state,
            commands::track_event,
            commands::get_usage_settings,
            commands::set_usage_settings,
            commands::get_crash_report_settings,
            commands::set_crash_report_settings,
            commands::installer_type,
            feedback::submit_bug_report,
            feedback::open_bug_report_page,
            audio::audio_load_soundfont,
            audio::audio_start,
            audio::audio_stop,
            audio::audio_load_song,
            audio::audio_transport,
            audio::audio_set_mix,
            audio::audio_set_chain,
            audio::audio_set_sounds,
            audio::audio_set_automation,
            audio::audio_set_track_eq,
            audio::audio_set_drum_mix,
            samples::commands::samples_list_folders,
            samples::commands::samples_scan_folder,
            samples::commands::samples_inspect_archive,
            samples::commands::samples_link_folder,
            samples::commands::samples_import_folder,
            samples::commands::samples_import_files,
            samples::commands::samples_import_archive,
            samples::commands::samples_cancel,
            samples::commands::samples_remove_folder,
            samples::commands::samples_relink_folder,
            samples::commands::samples_list_files,
            samples::commands::samples_probe_files,
            samples::commands::samples_resolve,
            samples::commands::samples_preview_start,
            samples::commands::samples_preview_stop,
            samples::commands::samples_preview_volume,
            audio::audio_load_source,
            audio::audio_add_take,
            audio::audio_forget_sources,
            audio::transfer::audio_source_size,
            audio::transfer::audio_source_chunk,
            audio::transfer::audio_stage_begin,
            audio::transfer::audio_stage_append,
            audio::transfer::audio_stage_finish,
            audio::transfer::audio_stage_abort,
            audio::audio_set_lanes,
            audio::audio_midi_live,
            audio::audio_midi_arm,
            audio::audio_midi_panic,
            audio::audio_instrument_editor,
            audio::audio_instrument_state,
            midi::midi_devices,
            midi::midi_device_update,
            midi::midi_device_forget,
            midi::midi_pad_preset,
            midi::midi_record_start,
            midi::midi_record_stop,
            midi::midi_inject,
            audio::audio_zero_crossing,
            audio::audio_extract_source,
            audio::audio_spectrogram,
            audio::audio_detect_beats,
            audio::audio_loudness,
            audio::audio_silent_regions,
            audio::audio_set_monitor,
            audio::audio_set_monitor_chain,
            audio::audio_input_channels,
            audio::audio_state,
            audio::audio_render,
            audio::library_list,
            audio::library_import,
            audio::library_update,
            audio::library_remove,
            audio::soundfonts_list,
            audio::soundfonts_catalogue,
            audio::soundfonts_import,
            audio::soundfonts_remove,
            audio::soundfonts_download,
            audio::soundfonts_cancel_download,
            audio::soundfonts_activate,
            audio::soundfonts_read,
            audio::kits_list,
            audio::kits_import,
            audio::kits_remove,
            audio::audio_set_track_kit,
            audio::plugins_scan,
            audio::plugins_set_enabled,
            audio::plugins_enabled,
            audio::plugin_open_editor,
            audio::plugin_close_editor,
            audio::plugin_save_state,
            audio::audio_plugin_info,
        ])
        .on_menu_event(menu::handle_event)
}

/// Starts the desktop application.
pub fn run() {
    let builder = Builder::default();
    // First, so a second launch hands its file to this instance before anything else starts.
    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        open_file::deliver(app, open_file::paths_from_args(args));
        open_file::show_main_window(app);
    }));
    let app = setup(builder)
        // Not in `setup`: the updater needs its public key and endpoint from tauri.conf.json,
        // which the integration tests' mock context does not have.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .menu(menu::build)
        .build(tauri::generate_context!())
        .expect("error while building Smart Beat");
    // Windows and Linux start Smart Beat with the file as an argument.
    open_file::queue_at_launch(app.handle(), open_file::paths_from_args(std::env::args()));
    // Quit in the Dock asks about unsaved tabs too (macOS; #280).
    quit_guard::install_system_quit(app.handle());
    app.run(|app, event| {
        // The last window went, or the system asked: unsaved tabs are asked about first (#280).
        if let tauri::RunEvent::ExitRequested { code, api, .. } = &event
            && quit_guard::on_exit_requested(app, *code)
        {
            api.prevent_exit();
        }
        // macOS: Finder double-click or "Open With", also while the app is already running.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            open_file::deliver(app, open_file::paths_from_urls(urls));
            open_file::show_main_window(app);
        }
        if matches!(event, tauri::RunEvent::Exit) {
            // Stop what the AI engine is doing first: a running transcription holds the model,
            // and unloading it would wait for the end of the song. A download keeps its part.
            if let Some(running) = app.try_state::<transcription::Running>() {
                running.cancel_all();
            }
            app.state::<recording::RecordingRun>().cancel();
            app.state::<stems::StemsRun>().cancel();
            app.state::<stems::umx_model::DownloadRun>().stop();
            app.state::<recording::muscriptor_model::DownloadRun>()
                .stop();
            // ggml's Metal backend asserts at process exit while a model is still loaded.
            recording::muscriptor::unload();
            flush_on_quit(app);
        }
    });
}

/// Sends the unsent usage counters once, ignoring the hourly pause. At most the upload timeout.
fn flush_on_quit<R: Runtime>(app: &tauri::AppHandle<R>) {
    // A Practice together session ends with the app, so the other side is not left hanging.
    if let Some(p) = app.try_state::<practice::PracticeState>() {
        p.leave();
    }
    // A network the app made (#258) goes with it, so the computer's Wi-Fi is not left hosting.
    if let Some(h) = app.try_state::<hotspot::HotspotState>() {
        let _ = h.stop();
    }
    if let Some(p) = app.try_state::<practice_signal::SignalState>() {
        p.leave();
    }
    if let Some(t) = app.try_state::<std::sync::Arc<telemetry::Telemetry>>() {
        t.flush_final();
    }
}
