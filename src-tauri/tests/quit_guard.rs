//! Integration tests: quitting asks the UI about unsaved tabs (#280), on Tauri's mock runtime.
//!
//! The mock runtime cannot exit (its `request_exit` is unimplemented), so these tests only take
//! the paths that hold a quit; the paths that let it pass are covered by `quit_guard::decide`.

use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value, json};
use smart_beat_lib::menu::{self, MAIN_WINDOW, MenuAction};
use smart_beat_lib::quit_guard::{self, QUIT_REQUESTED_EVENT, QuitGuard};
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{App, Listener, Manager, WebviewWindow, WebviewWindowBuilder};

fn app() -> App<MockRuntime> {
    smart_beat_lib::setup(mock_builder())
        .build(mock_context(noop_assets()))
        .expect("failed to build app")
}

fn main_window(app: &App<MockRuntime>) -> WebviewWindow<MockRuntime> {
    WebviewWindowBuilder::new(app, MAIN_WINDOW, Default::default())
        .build()
        .expect("failed to create window")
}

fn invoke(window: &WebviewWindow<MockRuntime>, cmd: &str) -> Result<Value, Value> {
    let url = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: url.parse().unwrap(),
            body: InvokeBody::Json(json!({})),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .map(|body| body.deserialize::<Value>().unwrap())
}

/// Counts the quit requests the UI gets.
fn quit_requests(app: &App<MockRuntime>) -> mpsc::Receiver<()> {
    let (tx, rx) = mpsc::channel();
    app.listen_any(QUIT_REQUESTED_EVENT, move |_| {
        let _ = tx.send(());
    });
    rx
}

#[test]
fn the_guard_starts_unarmed_and_the_ui_arms_it_over_ipc() {
    let app = app();
    let window = main_window(&app);
    assert!(!app.state::<QuitGuard>().is_armed());

    invoke(&window, "arm_quit_guard").expect("arm_quit_guard failed");

    assert!(app.state::<QuitGuard>().is_armed());
    assert!(!app.state::<QuitGuard>().is_allowed());
}

#[test]
fn file_quit_asks_the_ui_once_the_guard_is_armed() {
    let app = app();
    let window = main_window(&app);
    let asked = quit_requests(&app);
    invoke(&window, "arm_quit_guard").unwrap();

    // Cmd+Q and File › Quit are the custom Quit item: it goes through the guard, not app.exit.
    menu::dispatch(app.handle(), MenuAction::Quit).expect("dispatch failed");

    asked
        .recv_timeout(Duration::from_secs(1))
        .expect("the UI was not asked");
    // Still running, nothing allowed yet: the UI decides.
    assert!(!app.state::<QuitGuard>().is_allowed());
}

#[test]
fn the_close_button_is_held_and_asks_the_ui() {
    let app = app();
    let window = main_window(&app);
    let asked = quit_requests(&app);
    invoke(&window, "arm_quit_guard").unwrap();

    assert!(quit_guard::on_close_requested(app.handle()));
    asked
        .recv_timeout(Duration::from_secs(1))
        .expect("the UI was not asked");
}

#[test]
fn a_close_before_the_ui_is_up_is_not_held() {
    let app = app();
    let _window = main_window(&app);
    let asked = quit_requests(&app);

    assert!(!quit_guard::on_close_requested(app.handle()));
    assert!(!quit_guard::on_exit_requested(app.handle(), None));
    assert!(asked.recv_timeout(Duration::from_millis(100)).is_err());
}

#[test]
fn an_exit_request_without_a_code_is_held_and_the_apps_own_exit_passes() {
    let app = app();
    let window = main_window(&app);
    let asked = quit_requests(&app);
    invoke(&window, "arm_quit_guard").unwrap();

    // The last window went, or the system asked: held.
    assert!(quit_guard::on_exit_requested(app.handle(), None));
    asked.recv_timeout(Duration::from_secs(1)).unwrap();
    // `app.exit(0)` and the restart after an update carry a code: never held.
    assert!(!quit_guard::on_exit_requested(app.handle(), Some(0)));
    assert!(!quit_guard::on_exit_requested(app.handle(), Some(i32::MAX)));
    assert!(asked.recv_timeout(Duration::from_millis(100)).is_err());
}

#[test]
fn allow_quit_lets_the_next_quit_pass_without_asking() {
    let app = app();
    let window = main_window(&app);
    let asked = quit_requests(&app);
    invoke(&window, "arm_quit_guard").unwrap();

    // What the updater does before it restarts the app.
    invoke(&window, "allow_quit").expect("allow_quit failed");

    assert!(app.state::<QuitGuard>().is_allowed());
    assert!(!quit_guard::on_close_requested(app.handle()));
    assert!(!quit_guard::on_exit_requested(app.handle(), None));
    assert!(asked.recv_timeout(Duration::from_millis(100)).is_err());
}
