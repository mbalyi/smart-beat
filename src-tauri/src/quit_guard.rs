//! Asks before the app quits or its window closes while tabs have unsaved changes (#280).
//!
//! Every way out goes through [`QuitGuard`]: File › Quit and Cmd+Q (the custom Quit item, see
//! `menu.rs`), the window's close button ([`on_close_requested`]), an exit request of the
//! runtime ([`on_exit_requested`]) and, on macOS, Quit in the Dock or the app switcher
//! ([`install_system_quit`]). While the UI has armed the guard, each of them is held and the
//! UI gets [`QUIT_REQUESTED_EVENT`]; it lists the unsaved tabs and answers with
//! [`confirm_quit`] (or keeps the app open). The decision itself is [`decide`], a pure function.
//!
//! The app's own exits (an `exit(code)`, the restart after an update) always pass: they carry an
//! exit code, and the updater calls [`allow_quit`] before it restarts.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager, Runtime, State};

/// Sent to the webview when the user asked to quit and the UI decides (it has no payload).
pub const QUIT_REQUESTED_EVENT: &str = "app://quit-requested";

/// How the user (or the app) asked to quit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuitRequest {
    /// File › Quit or Cmd+Q.
    Menu,
    /// The close button of the main window (or File › Close Window).
    CloseButton,
    /// The runtime wants to exit: `code` is set for the app's own `exit(code)` and restarts,
    /// missing when the last window went or the system asked.
    Exit { code: Option<i32> },
    /// macOS: Quit in the Dock or the app switcher, a logout or a shutdown.
    System,
}

/// What happens with a quit request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuitDecision {
    /// Quit (or close) now.
    Proceed,
    /// Hold it and ask the UI, which answers with [`confirm_quit`] or keeps the app open.
    AskUi,
}

/// Decides a quit request. Nothing is held before the UI armed the guard (a webview that never
/// loaded must not keep the app from quitting), nor after it allowed the quit; an exit with a
/// code is the app's own and is never held.
pub fn decide(armed: bool, allowed: bool, request: QuitRequest) -> QuitDecision {
    if !armed || allowed {
        return QuitDecision::Proceed;
    }
    match request {
        QuitRequest::Exit { code: Some(_) } => QuitDecision::Proceed,
        QuitRequest::Menu
        | QuitRequest::CloseButton
        | QuitRequest::System
        | QuitRequest::Exit { code: None } => QuitDecision::AskUi,
    }
}

/// Whether the UI listens (armed) and whether it has allowed the quit.
#[derive(Debug, Default)]
pub struct QuitGuard {
    armed: AtomicBool,
    allowed: AtomicBool,
}

impl QuitGuard {
    /// The UI is up and answers [`QUIT_REQUESTED_EVENT`].
    pub fn arm(&self) {
        self.armed.store(true, Ordering::SeqCst);
    }

    /// The next quit passes without asking (the UI settled the unsaved tabs, or an update restarts).
    pub fn allow(&self) {
        self.allowed.store(true, Ordering::SeqCst);
    }

    pub fn is_armed(&self) -> bool {
        self.armed.load(Ordering::SeqCst)
    }

    pub fn is_allowed(&self) -> bool {
        self.allowed.load(Ordering::SeqCst)
    }

    pub fn decide(&self, request: QuitRequest) -> QuitDecision {
        decide(self.is_armed(), self.is_allowed(), request)
    }
}

/// Decides `request` with the app's guard; an app without one (it is always managed) quits.
fn decide_for<R: Runtime>(app: &AppHandle<R>, request: QuitRequest) -> QuitDecision {
    app.try_state::<QuitGuard>()
        .map_or(QuitDecision::Proceed, |guard| guard.decide(request))
}

/// Tells the UI the user wants to quit. Without a window to ask, the request passes.
fn ask_ui<R: Runtime>(app: &AppHandle<R>) -> QuitDecision {
    if app.webview_windows().is_empty() {
        return QuitDecision::Proceed;
    }
    match app.emit(QUIT_REQUESTED_EVENT, ()) {
        Ok(()) => QuitDecision::AskUi,
        Err(error) => {
            eprintln!("could not ask about quitting: {error}");
            QuitDecision::Proceed
        }
    }
}

/// Handles `request`: returns whether it must be held (the UI was asked).
pub fn hold<R: Runtime>(app: &AppHandle<R>, request: QuitRequest) -> bool {
    match decide_for(app, request) {
        QuitDecision::Proceed => false,
        QuitDecision::AskUi => ask_ui(app) == QuitDecision::AskUi,
    }
}

/// File › Quit and Cmd+Q: quits, or asks the UI first.
pub fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    if !hold(app, QuitRequest::Menu) {
        app.exit(0);
    }
}

/// The main window's close button: returns whether the close must be prevented.
pub fn on_close_requested<R: Runtime>(app: &AppHandle<R>) -> bool {
    hold(app, QuitRequest::CloseButton)
}

/// `RunEvent::ExitRequested`: returns whether the exit must be prevented.
pub fn on_exit_requested<R: Runtime>(app: &AppHandle<R>, code: Option<i32>) -> bool {
    hold(app, QuitRequest::Exit { code })
}

/// The UI is up: from now on quitting asks it first.
#[tauri::command]
pub fn arm_quit_guard(guard: State<'_, QuitGuard>) {
    guard.arm();
}

/// The next quit passes without asking (the updater calls it before it restarts the app).
#[tauri::command]
pub fn allow_quit(guard: State<'_, QuitGuard>) {
    guard.allow();
}

/// The UI settled the unsaved tabs (saved or discarded): the app quits now.
#[tauri::command]
pub fn confirm_quit<R: Runtime>(app: AppHandle<R>, guard: State<'_, QuitGuard>) {
    guard.allow();
    app.exit(0);
}

/// macOS: Quit in the Dock or the app switcher (and a logout) asks the app delegate whether to
/// terminate; tao does not, so the question is added to its delegate here. Call it once, on the
/// main thread, after the app is built.
#[cfg(target_os = "macos")]
pub fn install_system_quit<R: Runtime>(app: &AppHandle<R>) {
    macos::install(app.clone());
}

/// Other systems have no quit outside the window and the menu.
#[cfg(not(target_os = "macos"))]
pub fn install_system_quit<R: Runtime>(_app: &AppHandle<R>) {}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_char;
    use std::sync::OnceLock;

    use objc2::ffi::{class_addMethod, object_getClass};
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{class, msg_send, sel};
    use tauri::{AppHandle, Runtime};

    use super::{QuitRequest, hold};

    /// `NSTerminateCancel` and `NSTerminateNow` of `NSApplicationTerminateReply`.
    const TERMINATE_CANCEL: usize = 0;
    const TERMINATE_NOW: usize = 1;

    /// Whether the system may terminate the app now (asks the UI when it may not).
    type Answer = Box<dyn Fn() -> bool + Send + Sync>;
    static ANSWER: OnceLock<Answer> = OnceLock::new();

    extern "C-unwind" fn should_terminate(
        _this: &AnyObject,
        _cmd: Sel,
        _sender: *mut AnyObject,
    ) -> usize {
        let now = ANSWER.get().is_none_or(|answer| answer());
        if now { TERMINATE_NOW } else { TERMINATE_CANCEL }
    }

    pub(super) fn install<R: Runtime>(app: AppHandle<R>) {
        if ANSWER
            .set(Box::new(move || !hold(&app, QuitRequest::System)))
            .is_err()
        {
            return; // installed already
        }
        // SAFETY: called on the main thread once the event loop (and tao's delegate) exists; the
        // method is added to the delegate's own class with the signature AppKit calls it with
        // (`- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender`).
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            if ns_app.is_null() {
                return;
            }
            let delegate: *mut AnyObject = msg_send![ns_app, delegate];
            if delegate.is_null() {
                eprintln!("no app delegate: Quit in the Dock will not ask about unsaved tabs");
                return;
            }
            let class = object_getClass(delegate) as *mut AnyClass;
            let imp: Imp = std::mem::transmute::<
                extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize,
                Imp,
            >(should_terminate);
            let types = c"Q@:@".as_ptr() as *const c_char;
            let _ = class_addMethod(class, sel!(applicationShouldTerminate:), imp, types);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EVERY_ASKING_REQUEST: [QuitRequest; 4] = [
        QuitRequest::Menu,
        QuitRequest::CloseButton,
        QuitRequest::System,
        QuitRequest::Exit { code: None },
    ];

    #[test]
    fn nothing_is_held_before_the_ui_arms_the_guard() {
        for request in EVERY_ASKING_REQUEST {
            assert_eq!(
                decide(false, false, request),
                QuitDecision::Proceed,
                "{request:?}"
            );
        }
    }

    #[test]
    fn an_armed_guard_asks_the_ui_about_every_user_quit() {
        for request in EVERY_ASKING_REQUEST {
            assert_eq!(
                decide(true, false, request),
                QuitDecision::AskUi,
                "{request:?}"
            );
        }
    }

    #[test]
    fn the_apps_own_exits_and_restarts_always_pass() {
        assert_eq!(
            decide(true, false, QuitRequest::Exit { code: Some(0) }),
            QuitDecision::Proceed
        );
        // tauri's RESTART_EXIT_CODE (the restart after an update).
        assert_eq!(
            decide(
                true,
                false,
                QuitRequest::Exit {
                    code: Some(i32::MAX)
                }
            ),
            QuitDecision::Proceed
        );
    }

    #[test]
    fn an_allowed_quit_passes_whatever_asked() {
        for request in EVERY_ASKING_REQUEST {
            assert_eq!(
                decide(true, true, request),
                QuitDecision::Proceed,
                "{request:?}"
            );
        }
    }

    #[test]
    fn the_guard_starts_open_and_follows_arm_and_allow() {
        let guard = QuitGuard::default();
        assert!(!guard.is_armed());
        assert_eq!(guard.decide(QuitRequest::Menu), QuitDecision::Proceed);
        guard.arm();
        assert!(guard.is_armed());
        assert_eq!(guard.decide(QuitRequest::Menu), QuitDecision::AskUi);
        guard.allow();
        assert!(guard.is_allowed());
        assert_eq!(
            guard.decide(QuitRequest::CloseButton),
            QuitDecision::Proceed
        );
    }
}
