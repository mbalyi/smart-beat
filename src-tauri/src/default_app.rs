//! Smart Beat as the default app for MIDI files (#288).
//!
//! The file association (`tauri.conf.json`) only makes Smart Beat a choice for `.mid` and
//! `.midi` files: other apps (VLC, MuseScore) claim MIDI too, so the system may still give the
//! files to them. These commands read whether Smart Beat is the default and, when the user asks,
//! make it the default:
//!
//! - macOS: Launch Services' default handler for the system type `public.midi-audio`.
//! - Windows: apps cannot set the user's choice, so Make default opens Settings › Default apps
//!   for Smart Beat (registered by the installer under `Software\RegisteredApplications`).
//! - Linux: `xdg-mime` with the installed `Smart Beat.desktop`.
//!
//! The logic of each system is plain code behind a small trait, so the tests run it with fakes
//! on every system. Only the calls into the system itself are built per system.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Runtime};

use crate::error::{CommandError, ErrorKind};

/// What the page shows for "Open MIDI files with Smart Beat".
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiDefaultApp {
    /// This install can make Smart Beat the default for MIDI files (false: a dev build that is
    /// not an .app bundle, an AppImage or other Linux install without an installed
    /// "Smart Beat.desktop", an unknown OS).
    pub supported: bool,
    /// Smart Beat is the default app for MIDI files now; None when it cannot be read.
    pub is_default: Option<bool>,
    /// Windows: apps cannot set the default, so Make default opens Settings › Default apps
    /// instead.
    pub opens_settings: bool,
}

impl MidiDefaultApp {
    /// This install cannot be the default for MIDI files.
    pub const UNSUPPORTED: Self = Self {
        supported: false,
        is_default: None,
        opens_settings: false,
    };
}

#[track_caller]
fn failed(message: impl Into<String>) -> CommandError {
    CommandError::new(ErrorKind::Io, message)
}

/// Whether Smart Beat is the default app for MIDI files now.
#[tauri::command(async)]
pub fn midi_default_app<R: Runtime>(app: AppHandle<R>) -> Result<MidiDefaultApp, CommandError> {
    Ok(status_here(&app))
}

/// Makes Smart Beat the default app for MIDI files (Windows: opens Settings › Default apps),
/// then reads the state back. The only place that changes the default.
#[tauri::command(async)]
pub fn make_midi_default_app<R: Runtime>(
    app: AppHandle<R>,
) -> Result<MidiDefaultApp, CommandError> {
    make_default_here(&app)
}

#[cfg(target_os = "macos")]
fn status_here<R: Runtime>(_app: &AppHandle<R>) -> MidiDefaultApp {
    mac::status(&mac::System)
}

#[cfg(target_os = "macos")]
fn make_default_here<R: Runtime>(_app: &AppHandle<R>) -> Result<MidiDefaultApp, CommandError> {
    mac::make_default(&mac::System)
}

#[cfg(windows)]
fn status_here<R: Runtime>(app: &AppHandle<R>) -> MidiDefaultApp {
    windows::status(&windows::System { app })
}

#[cfg(windows)]
fn make_default_here<R: Runtime>(app: &AppHandle<R>) -> Result<MidiDefaultApp, CommandError> {
    windows::make_default(&windows::System { app })
}

#[cfg(target_os = "linux")]
fn status_here<R: Runtime>(_app: &AppHandle<R>) -> MidiDefaultApp {
    linux::status(&linux::system_data_dirs(), &linux::System)
}

#[cfg(target_os = "linux")]
fn make_default_here<R: Runtime>(_app: &AppHandle<R>) -> Result<MidiDefaultApp, CommandError> {
    linux::make_default(&linux::system_data_dirs(), &linux::System)
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
fn status_here<R: Runtime>(_app: &AppHandle<R>) -> MidiDefaultApp {
    MidiDefaultApp::UNSUPPORTED
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
fn make_default_here<R: Runtime>(_app: &AppHandle<R>) -> Result<MidiDefaultApp, CommandError> {
    Err(failed(
        "Smart Beat cannot be the default app for MIDI files on this system.",
    ))
}

/// macOS: Launch Services' default handler for `public.midi-audio`.
pub mod mac {
    use super::*;

    /// The system type of `.mid` and `.midi` files.
    pub const MIDI_CONTENT_TYPE: &str = "public.midi-audio";

    /// `kLSApplicationNotFoundErr`: Launch Services does not know the app.
    const APPLICATION_NOT_FOUND: i32 = -10814;

    /// The bundle the running app was started from.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct MainBundle {
        pub path: String,
        pub identifier: Option<String>,
    }

    /// The Launch Services calls behind the commands.
    pub trait LaunchServices {
        fn main_bundle(&self) -> MainBundle;
        /// The bundle id of the default app for `content_type`, None when there is none.
        fn default_handler(&self, content_type: &str) -> Option<String>;
        /// Makes `bundle_id` the default app for `content_type`; the error is the OSStatus.
        fn set_default_handler(&self, content_type: &str, bundle_id: &str) -> Result<(), i32>;
    }

    /// The bundle id when the app runs from an `.app` bundle that has one (not a dev build).
    pub fn bundle_id(bundle: &MainBundle) -> Option<&str> {
        let path = bundle.path.trim_end_matches('/');
        let is_app = Path::new(path)
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"));
        bundle
            .identifier
            .as_deref()
            .map(str::trim)
            .filter(|id| is_app && !id.is_empty())
    }

    pub fn status(ls: &impl LaunchServices) -> MidiDefaultApp {
        let bundle = ls.main_bundle();
        let Some(id) = bundle_id(&bundle) else {
            return MidiDefaultApp::UNSUPPORTED;
        };
        let handler = ls.default_handler(MIDI_CONTENT_TYPE);
        MidiDefaultApp {
            supported: true,
            is_default: Some(handler.is_some_and(|handler| handler.eq_ignore_ascii_case(id))),
            opens_settings: false,
        }
    }

    pub fn make_default(ls: &impl LaunchServices) -> Result<MidiDefaultApp, CommandError> {
        let bundle = ls.main_bundle();
        let Some(id) = bundle_id(&bundle) else {
            return Err(failed(
                "This copy of Smart Beat is not an installed app, so it cannot be the default \
                 app for MIDI files.",
            ));
        };
        ls.set_default_handler(MIDI_CONTENT_TYPE, id)
            .map_err(set_error)?;
        Ok(status(ls))
    }

    /// A readable message for a failed `LSSetDefaultRoleHandlerForContentType`.
    #[track_caller]
    pub fn set_error(status: i32) -> CommandError {
        if status == APPLICATION_NOT_FOUND {
            failed(
                "macOS does not know this copy of Smart Beat yet. Move it to the Applications \
                 folder, open it from there and try again.",
            )
        } else {
            failed(format!(
                "macOS did not make Smart Beat the default app for MIDI files (error {status})."
            ))
        }
    }

    /// The real Launch Services.
    #[cfg(target_os = "macos")]
    pub struct System;

    #[cfg(target_os = "macos")]
    mod ffi {
        use std::ffi::c_void;

        /// `kLSRolesAll`.
        pub const ROLES_ALL: u32 = 0xFFFF_FFFF;

        #[link(name = "CoreServices", kind = "framework")]
        unsafe extern "C" {
            /// Returns a copied `CFStringRef` (the caller releases it) or NULL.
            pub fn LSCopyDefaultRoleHandlerForContentType(
                content_type: *const c_void,
                role: u32,
            ) -> *mut c_void;
            /// Returns an `OSStatus`.
            pub fn LSSetDefaultRoleHandlerForContentType(
                content_type: *const c_void,
                role: u32,
                handler_bundle_id: *const c_void,
            ) -> i32;
        }
    }

    #[cfg(target_os = "macos")]
    impl LaunchServices for System {
        fn main_bundle(&self) -> MainBundle {
            let bundle = objc2_foundation::NSBundle::mainBundle();
            MainBundle {
                path: bundle.bundlePath().to_string(),
                identifier: bundle.bundleIdentifier().map(|id| id.to_string()),
            }
        }

        fn default_handler(&self, content_type: &str) -> Option<String> {
            use objc2::rc::Retained;
            use objc2_foundation::NSString;

            let content_type = NSString::from_str(content_type);
            // SAFETY: an NSString is toll-free bridged to a CFStringRef. The result is a copy we
            // own (the "Copy" rule), released when the `Retained` drops.
            let handler = unsafe {
                let raw = ffi::LSCopyDefaultRoleHandlerForContentType(
                    Retained::as_ptr(&content_type).cast(),
                    ffi::ROLES_ALL,
                );
                Retained::<NSString>::from_raw(raw.cast())
            };
            handler.map(|handler| handler.to_string())
        }

        fn set_default_handler(&self, content_type: &str, bundle_id: &str) -> Result<(), i32> {
            use objc2::rc::Retained;
            use objc2_foundation::NSString;

            let content_type = NSString::from_str(content_type);
            let bundle_id = NSString::from_str(bundle_id);
            // SAFETY: both NSStrings are toll-free bridged to CFStringRefs and outlive the call.
            let status = unsafe {
                ffi::LSSetDefaultRoleHandlerForContentType(
                    Retained::as_ptr(&content_type).cast(),
                    ffi::ROLES_ALL,
                    Retained::as_ptr(&bundle_id).cast(),
                )
            };
            if status == 0 { Ok(()) } else { Err(status) }
        }
    }
}

/// Windows: the app of the user's choice for `.mid`, and Settings › Default apps.
pub mod windows {
    use super::*;

    /// The name the installer registers under `Software\RegisteredApplications`.
    pub const REGISTERED_APP: &str = "Smart Beat";

    /// Default apps for Smart Beat registered for this user.
    pub const SETTINGS_USER: &str = "ms-settings:defaultapps?registeredAppUser=Smart%20Beat";
    /// Default apps for Smart Beat registered for all users.
    pub const SETTINGS_MACHINE: &str = "ms-settings:defaultapps?registeredAppMachine=Smart%20Beat";
    /// The Default apps page, when Smart Beat is not registered.
    pub const SETTINGS: &str = "ms-settings:defaultapps";

    /// Where `Software\RegisteredApplications` is read.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Hive {
        CurrentUser,
        LocalMachine,
    }

    /// The Windows calls behind the commands.
    pub trait Shell {
        /// The program that opens `.mid` files now, None when it cannot be read.
        fn midi_handler(&self) -> Option<PathBuf>;
        /// The ProgId that opens `.mid` files now (the user's choice), None when it cannot be read.
        fn midi_progid(&self) -> Option<String>;
        /// This program, None when it cannot be read.
        fn current_exe(&self) -> Option<PathBuf>;
        /// `Software\RegisteredApplications` in `hive` has a "Smart Beat" value.
        fn registered(&self, hive: Hive) -> bool;
        fn open(&self, uri: &str) -> Result<(), CommandError>;
    }

    /// The Default apps page to open: Smart Beat's own when the installer registered it.
    pub fn settings_uri(registered_user: bool, registered_machine: bool) -> &'static str {
        if registered_user {
            SETTINGS_USER
        } else if registered_machine {
            SETTINGS_MACHINE
        } else {
            SETTINGS
        }
    }

    /// A path in one spelling: no quotes, no `\\?\` prefix, backslashes, lower case.
    pub fn normalize(path: &Path) -> String {
        let text = path.to_string_lossy();
        let text = text.trim().trim_matches('"').replace('/', "\\");
        let text = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{rest}")
        } else {
            text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
        };
        text.to_lowercase()
    }

    /// The MSI's advertised ProgIds (`{productName}.{ext}` in Tauri's main.wxs). Their open command
    /// is an advertised one, so the program read for it may not be the plain path of this exe.
    pub const MSI_PROGIDS: [&str; 2] = ["Smart Beat.mid", "Smart Beat.midi"];

    /// The ProgId is one of the MSI's own (ProgIds ignore case).
    pub fn is_smart_beat_progid(progid: &str) -> bool {
        MSI_PROGIDS
            .iter()
            .any(|own| own.eq_ignore_ascii_case(progid.trim()))
    }

    /// The two paths name the same program (Windows paths ignore case).
    pub fn same_exe(a: &Path, b: &Path) -> bool {
        normalize(a) == normalize(b)
    }

    pub fn status(shell: &impl Shell) -> MidiDefaultApp {
        let by_exe = shell
            .midi_handler()
            .zip(shell.current_exe())
            .map(|(handler, exe)| same_exe(&handler, &exe));
        let by_progid = shell.midi_progid().map(|id| is_smart_beat_progid(&id));
        let is_default = match (by_exe, by_progid) {
            (Some(true), _) | (_, Some(true)) => Some(true),
            (None, None) => None,
            _ => Some(false),
        };
        MidiDefaultApp {
            supported: true,
            is_default,
            opens_settings: true,
        }
    }

    pub fn make_default(shell: &impl Shell) -> Result<MidiDefaultApp, CommandError> {
        let uri = settings_uri(
            shell.registered(Hive::CurrentUser),
            shell.registered(Hive::LocalMachine),
        );
        shell.open(uri)?;
        Ok(status(shell))
    }

    /// The real Windows shell; Settings opens through the opener plugin.
    #[cfg(windows)]
    pub struct System<'a, R: Runtime> {
        pub app: &'a AppHandle<R>,
    }

    #[cfg(windows)]
    impl<R: Runtime> Shell for System<'_, R> {
        fn midi_handler(&self) -> Option<PathBuf> {
            use ::windows::Win32::UI::Shell::ASSOCSTR_EXECUTABLE;

            assoc_string(ASSOCSTR_EXECUTABLE).map(PathBuf::from)
        }

        fn midi_progid(&self) -> Option<String> {
            use ::windows::Win32::UI::Shell::ASSOCSTR_PROGID;

            assoc_string(ASSOCSTR_PROGID).map(|id| id.to_string_lossy().into_owned())
        }

        fn current_exe(&self) -> Option<PathBuf> {
            std::env::current_exe().ok()
        }

        fn registered(&self, hive: Hive) -> bool {
            use ::windows::Win32::Foundation::ERROR_SUCCESS;
            use ::windows::Win32::System::Registry::{
                HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_ANY, RegGetValueW,
            };
            use ::windows::core::w;

            let key = match hive {
                Hive::CurrentUser => HKEY_CURRENT_USER,
                Hive::LocalMachine => HKEY_LOCAL_MACHINE,
            };
            // SAFETY: no data is read, only whether the value exists.
            let found = unsafe {
                RegGetValueW(
                    key,
                    w!(r"Software\RegisteredApplications"),
                    w!("Smart Beat"),
                    RRF_RT_ANY,
                    None,
                    None,
                    None,
                )
            };
            found == ERROR_SUCCESS
        }

        fn open(&self, uri: &str) -> Result<(), CommandError> {
            use tauri_plugin_opener::OpenerExt;

            self.app
                .opener()
                .open_url(uri, None::<&str>)
                .map_err(|e| failed(format!("Could not open Default apps in Settings ({e}).")))
        }
    }

    /// What the shell associates with `.mid` for the open verb (`kind`), None when it says nothing.
    #[cfg(windows)]
    fn assoc_string(kind: ::windows::Win32::UI::Shell::ASSOCSTR) -> Option<std::ffi::OsString> {
        use std::ffi::OsString;
        use std::os::windows::ffi::OsStringExt;

        use ::windows::Win32::UI::Shell::{ASSOCF_NONE, AssocQueryStringW};
        use ::windows::core::{PWSTR, w};

        let mut len = 0u32;
        // SAFETY: with no buffer the call only writes the length it needs into `len`.
        let sized =
            unsafe { AssocQueryStringW(ASSOCF_NONE, kind, w!(".mid"), w!("open"), None, &mut len) };
        if sized.is_err() || len == 0 {
            return None;
        }
        let mut buffer = vec![0u16; len as usize];
        // SAFETY: `buffer` holds `len` UTF-16 units, as the call was told.
        let read = unsafe {
            AssocQueryStringW(
                ASSOCF_NONE,
                kind,
                w!(".mid"),
                w!("open"),
                Some(PWSTR(buffer.as_mut_ptr())),
                &mut len,
            )
        };
        if read.is_err() {
            return None;
        }
        let end = buffer
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(buffer.len());
        let text = OsString::from_wide(&buffer[..end]);
        (!text.is_empty()).then_some(text)
    }
}

/// Linux: `xdg-mime` with the installed `Smart Beat.desktop`.
pub mod linux {
    use std::ffi::OsString;

    use super::*;

    /// Tauri names the desktop file after the product name.
    pub const DESKTOP_FILE: &str = "Smart Beat.desktop";
    /// The MIME types of MIDI files (many desktops use `audio/x-midi`).
    pub const MIDI_MIME_TYPES: [&str; 2] = ["audio/midi", "audio/x-midi"];

    /// Why `xdg-mime` gave no answer.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum XdgMimeError {
        /// `xdg-mime` is not installed.
        Missing,
        /// It ran and failed, with its own words.
        Failed(String),
    }

    /// Runs `xdg-mime` and returns what it printed.
    pub trait XdgMime {
        fn run(&self, args: &[&str]) -> Result<String, XdgMimeError>;
    }

    /// The data folders desktop files are installed in, by the XDG base directory spec:
    /// `$XDG_DATA_HOME` (default `~/.local/share`), then `$XDG_DATA_DIRS` (default
    /// `/usr/local/share:/usr/share`). Relative paths are ignored, as the spec says. The lists
    /// are split on `:` whatever system runs the tests.
    pub fn data_dirs(
        data_home: Option<OsString>,
        home: Option<OsString>,
        data_dirs: Option<OsString>,
    ) -> Vec<PathBuf> {
        fn text(value: OsString) -> String {
            value
                .into_string()
                .unwrap_or_else(|value| value.to_string_lossy().into_owned())
        }
        let absolute = |path: &String| path.starts_with('/');
        let mut dirs = Vec::new();
        match data_home.map(text).filter(absolute) {
            Some(dir) => dirs.push(PathBuf::from(dir)),
            None => {
                if let Some(home) = home.map(text).filter(absolute) {
                    dirs.push(PathBuf::from(home).join(".local").join("share"));
                }
            }
        }
        let system: Vec<PathBuf> = data_dirs
            .map(text)
            .map(|list| {
                list.split(':')
                    .map(str::to_owned)
                    .filter(absolute)
                    .map(PathBuf::from)
                    .collect()
            })
            .unwrap_or_default();
        if system.is_empty() {
            dirs.push(PathBuf::from("/usr/local/share"));
            dirs.push(PathBuf::from("/usr/share"));
        } else {
            dirs.extend(system);
        }
        dirs
    }

    /// The data folders of this session.
    pub fn system_data_dirs() -> Vec<PathBuf> {
        data_dirs(
            std::env::var_os("XDG_DATA_HOME"),
            std::env::var_os("HOME"),
            std::env::var_os("XDG_DATA_DIRS"),
        )
    }

    /// The installed `Smart Beat.desktop` in the first data folder that has one.
    pub fn find_desktop_file(data_dirs: &[PathBuf]) -> Option<PathBuf> {
        data_dirs
            .iter()
            .map(|dir| dir.join("applications").join(DESKTOP_FILE))
            .find(|path| path.is_file())
    }

    /// `xdg-mime query default audio/midi`.
    pub fn query_args() -> [&'static str; 3] {
        ["query", "default", MIDI_MIME_TYPES[0]]
    }

    /// `xdg-mime default "Smart Beat.desktop" audio/midi audio/x-midi`.
    pub fn set_args() -> [&'static str; 4] {
        [
            "default",
            DESKTOP_FILE,
            MIDI_MIME_TYPES[0],
            MIDI_MIME_TYPES[1],
        ]
    }

    /// The answer of `xdg-mime query default` names Smart Beat's desktop file.
    pub fn is_smart_beat(answer: &str) -> bool {
        answer
            .split([';', '\n'])
            .map(str::trim)
            .find(|entry| !entry.is_empty())
            .is_some_and(|entry| entry == DESKTOP_FILE)
    }

    pub fn status(data_dirs: &[PathBuf], xdg: &impl XdgMime) -> MidiDefaultApp {
        if find_desktop_file(data_dirs).is_none() {
            return MidiDefaultApp::UNSUPPORTED;
        }
        match xdg.run(&query_args()) {
            Ok(answer) => MidiDefaultApp {
                supported: true,
                is_default: Some(is_smart_beat(&answer)),
                opens_settings: false,
            },
            Err(XdgMimeError::Missing) => MidiDefaultApp::UNSUPPORTED,
            Err(XdgMimeError::Failed(_)) => MidiDefaultApp {
                supported: true,
                is_default: None,
                opens_settings: false,
            },
        }
    }

    pub fn make_default(
        data_dirs: &[PathBuf],
        xdg: &impl XdgMime,
    ) -> Result<MidiDefaultApp, CommandError> {
        if find_desktop_file(data_dirs).is_none() {
            return Err(failed(
                "Smart Beat is not installed with a desktop file here (an AppImage, for \
                 example), so it cannot be the default app for MIDI files.",
            ));
        }
        xdg.run(&set_args()).map_err(|e| match e {
            XdgMimeError::Missing => failed(
                "xdg-mime is not installed, so Smart Beat cannot set the default app for MIDI \
                 files. Install xdg-utils and try again.",
            ),
            XdgMimeError::Failed(why) => failed(format!(
                "Could not make Smart Beat the default app for MIDI files ({why})."
            )),
        })?;
        Ok(status(data_dirs, xdg))
    }

    /// The real `xdg-mime`.
    #[cfg(target_os = "linux")]
    pub struct System;

    #[cfg(target_os = "linux")]
    impl XdgMime for System {
        fn run(&self, args: &[&str]) -> Result<String, XdgMimeError> {
            let output = std::process::Command::new("xdg-mime")
                .args(args)
                .output()
                .map_err(|e| match e.kind() {
                    std::io::ErrorKind::NotFound => XdgMimeError::Missing,
                    _ => XdgMimeError::Failed(e.to_string()),
                })?;
            if output.status.success() {
                Ok(String::from_utf8_lossy(&output.stdout).into_owned())
            } else {
                let why = String::from_utf8_lossy(&output.stderr).trim().to_owned();
                Err(XdgMimeError::Failed(if why.is_empty() {
                    output.status.to_string()
                } else {
                    why
                }))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::fs;

    use super::*;

    #[test]
    fn serializes_in_camel_case() {
        let state = MidiDefaultApp {
            supported: true,
            is_default: Some(false),
            opens_settings: true,
        };
        assert_eq!(
            serde_json::to_value(&state).unwrap(),
            serde_json::json!({ "supported": true, "isDefault": false, "opensSettings": true })
        );
        assert_eq!(
            serde_json::to_value(MidiDefaultApp::UNSUPPORTED).unwrap(),
            serde_json::json!({ "supported": false, "isDefault": null, "opensSettings": false })
        );
    }

    mod mac_logic {
        use super::*;
        use crate::default_app::mac::{self, LaunchServices, MainBundle};

        const ID: &str = "com.mbalyi.smartbeat";

        struct FakeLaunchServices {
            bundle: MainBundle,
            handler: RefCell<Option<String>>,
            set_result: Result<(), i32>,
            sets: RefCell<Vec<(String, String)>>,
        }

        impl FakeLaunchServices {
            fn new(path: &str, identifier: Option<&str>, handler: Option<&str>) -> Self {
                Self {
                    bundle: MainBundle {
                        path: path.to_owned(),
                        identifier: identifier.map(str::to_owned),
                    },
                    handler: RefCell::new(handler.map(str::to_owned)),
                    set_result: Ok(()),
                    sets: RefCell::new(Vec::new()),
                }
            }

            fn installed(handler: Option<&str>) -> Self {
                Self::new("/Applications/Smart Beat.app", Some(ID), handler)
            }
        }

        impl LaunchServices for FakeLaunchServices {
            fn main_bundle(&self) -> MainBundle {
                self.bundle.clone()
            }

            fn default_handler(&self, content_type: &str) -> Option<String> {
                assert_eq!(content_type, "public.midi-audio");
                self.handler.borrow().clone()
            }

            fn set_default_handler(&self, content_type: &str, bundle_id: &str) -> Result<(), i32> {
                self.sets
                    .borrow_mut()
                    .push((content_type.to_owned(), bundle_id.to_owned()));
                self.set_result?;
                *self.handler.borrow_mut() = Some(bundle_id.to_owned());
                Ok(())
            }
        }

        fn bundle(path: &str, identifier: Option<&str>) -> MainBundle {
            MainBundle {
                path: path.to_owned(),
                identifier: identifier.map(str::to_owned),
            }
        }

        #[test]
        fn bundle_id_needs_an_app_bundle_with_an_identifier() {
            assert_eq!(
                mac::bundle_id(&bundle("/Applications/Smart Beat.app", Some(ID))),
                Some(ID)
            );
            assert_eq!(
                mac::bundle_id(&bundle("/Applications/Smart Beat.APP/", Some(ID))),
                Some(ID)
            );
            // A dev build runs the bare binary from target/debug.
            assert_eq!(
                mac::bundle_id(&bundle("/repo/src-tauri/target/debug", Some(ID))),
                None
            );
            assert_eq!(
                mac::bundle_id(&bundle("/Applications/Smart Beat.app", None)),
                None
            );
            assert_eq!(
                mac::bundle_id(&bundle("/Applications/Smart Beat.app", Some(" "))),
                None
            );
        }

        #[test]
        fn status_compares_the_handler_with_the_bundle_id_ignoring_case() {
            let ls = FakeLaunchServices::installed(Some("COM.MBALYI.SmartBeat"));
            assert_eq!(
                mac::status(&ls),
                MidiDefaultApp {
                    supported: true,
                    is_default: Some(true),
                    opens_settings: false,
                }
            );
            let ls = FakeLaunchServices::installed(Some("org.videolan.vlc"));
            assert_eq!(mac::status(&ls).is_default, Some(false));
        }

        #[test]
        fn status_without_a_handler_is_not_default() {
            let ls = FakeLaunchServices::installed(None);
            assert_eq!(mac::status(&ls).is_default, Some(false));
            assert!(mac::status(&ls).supported);
        }

        #[test]
        fn status_of_a_dev_build_is_unsupported() {
            let ls = FakeLaunchServices::new("/repo/target/debug", Some(ID), Some(ID));
            assert_eq!(mac::status(&ls), MidiDefaultApp::UNSUPPORTED);
        }

        #[test]
        fn make_default_sets_the_handler_and_reads_it_back() {
            let ls = FakeLaunchServices::installed(Some("org.musescore.MuseScore"));
            let state = mac::make_default(&ls).unwrap();
            assert_eq!(
                *ls.sets.borrow(),
                vec![("public.midi-audio".to_owned(), ID.to_owned())]
            );
            assert_eq!(state.is_default, Some(true));
            assert!(state.supported);
        }

        #[test]
        fn make_default_returns_the_set_error_and_reports_nothing_as_default() {
            let mut ls = FakeLaunchServices::installed(Some("org.videolan.vlc"));
            ls.set_result = Err(-54);
            let error = mac::make_default(&ls).unwrap_err();
            assert_eq!(error.kind, ErrorKind::Io);
            assert!(error.message.contains("error -54"), "{}", error.message);
            assert_eq!(mac::status(&ls).is_default, Some(false));
        }

        #[test]
        fn make_default_of_a_dev_build_sets_nothing() {
            let ls = FakeLaunchServices::new("/repo/target/debug", None, None);
            let error = mac::make_default(&ls).unwrap_err();
            assert!(error.message.contains("not an installed app"));
            assert!(ls.sets.borrow().is_empty());
        }

        #[test]
        fn an_unknown_app_gets_a_readable_message() {
            assert!(
                mac::set_error(-10814)
                    .message
                    .contains("Move it to the Applications folder")
            );
        }
    }

    mod windows_logic {
        use super::*;
        use crate::default_app::windows::{self, Hive, Shell};

        const EXE: &str = r"C:\Program Files\Smart Beat\smart-beat.exe";

        struct FakeShell {
            handler: Option<PathBuf>,
            progid: Option<String>,
            exe: Option<PathBuf>,
            user: bool,
            machine: bool,
            open_result: Result<(), CommandError>,
            opened: RefCell<Vec<String>>,
        }

        impl FakeShell {
            fn new(handler: Option<&str>) -> Self {
                Self {
                    handler: handler.map(PathBuf::from),
                    progid: None,
                    exe: Some(PathBuf::from(EXE)),
                    user: false,
                    machine: false,
                    open_result: Ok(()),
                    opened: RefCell::new(Vec::new()),
                }
            }
        }

        impl Shell for FakeShell {
            fn midi_handler(&self) -> Option<PathBuf> {
                self.handler.clone()
            }

            fn midi_progid(&self) -> Option<String> {
                self.progid.clone()
            }

            fn current_exe(&self) -> Option<PathBuf> {
                self.exe.clone()
            }

            fn registered(&self, hive: Hive) -> bool {
                match hive {
                    Hive::CurrentUser => self.user,
                    Hive::LocalMachine => self.machine,
                }
            }

            fn open(&self, uri: &str) -> Result<(), CommandError> {
                self.opened.borrow_mut().push(uri.to_owned());
                self.open_result.clone()
            }
        }

        #[test]
        fn settings_uri_prefers_the_user_registration_then_the_machine_one() {
            assert_eq!(
                windows::settings_uri(true, true),
                "ms-settings:defaultapps?registeredAppUser=Smart%20Beat"
            );
            assert_eq!(
                windows::settings_uri(false, true),
                "ms-settings:defaultapps?registeredAppMachine=Smart%20Beat"
            );
            assert_eq!(
                windows::settings_uri(false, false),
                "ms-settings:defaultapps"
            );
        }

        #[test]
        fn same_exe_ignores_case_quotes_slashes_and_the_long_path_prefix() {
            let exe = Path::new(EXE);
            for other in [
                r"c:\program files\smart beat\SMART-BEAT.EXE",
                r#""C:\Program Files\Smart Beat\smart-beat.exe""#,
                r"C:/Program Files/Smart Beat/smart-beat.exe",
                r"\\?\C:\Program Files\Smart Beat\smart-beat.exe",
            ] {
                assert!(windows::same_exe(exe, Path::new(other)), "{other}");
            }
            assert!(windows::same_exe(
                Path::new(r"\\?\UNC\server\apps\smart-beat.exe"),
                Path::new(r"\\server\apps\smart-beat.exe"),
            ));
            assert!(!windows::same_exe(
                exe,
                Path::new(r"C:\Program Files\VideoLAN\VLC\vlc.exe")
            ));
        }

        #[test]
        fn status_compares_the_handler_with_this_exe() {
            let shell = FakeShell::new(Some(&EXE.to_uppercase()));
            assert_eq!(
                windows::status(&shell),
                MidiDefaultApp {
                    supported: true,
                    is_default: Some(true),
                    opens_settings: true,
                }
            );
            let shell = FakeShell::new(Some(r"C:\Program Files\VideoLAN\VLC\vlc.exe"));
            assert_eq!(windows::status(&shell).is_default, Some(false));
        }

        /// An MSI install: the advertised open command may not read back as this exe's path.
        #[test]
        fn status_counts_the_msi_progid_as_smart_beat() {
            let mut shell = FakeShell::new(Some(r"C:\Windows\System32\msiexec.exe"));
            shell.progid = Some("smart beat.mid".to_owned());
            assert_eq!(windows::status(&shell).is_default, Some(true));

            let mut shell = FakeShell::new(None);
            shell.progid = Some("Smart Beat.midi".to_owned());
            assert_eq!(windows::status(&shell).is_default, Some(true));

            let mut shell = FakeShell::new(None);
            shell.progid = Some("VLC.mid".to_owned());
            assert_eq!(windows::status(&shell).is_default, Some(false));
        }

        #[test]
        fn status_is_unknown_when_the_handler_or_exe_cannot_be_read() {
            let shell = FakeShell::new(None);
            let state = windows::status(&shell);
            assert!(state.supported && state.opens_settings);
            assert_eq!(state.is_default, None);

            let mut shell = FakeShell::new(Some(EXE));
            shell.exe = None;
            assert_eq!(windows::status(&shell).is_default, None);
        }

        #[test]
        fn make_default_opens_the_registered_settings_page_and_reads_back() {
            let mut shell = FakeShell::new(Some(EXE));
            shell.machine = true;
            let state = windows::make_default(&shell).unwrap();
            assert_eq!(
                *shell.opened.borrow(),
                vec!["ms-settings:defaultapps?registeredAppMachine=Smart%20Beat".to_owned()]
            );
            assert_eq!(state.is_default, Some(true));
        }

        #[test]
        fn make_default_returns_the_open_error() {
            let mut shell = FakeShell::new(Some(r"C:\vlc.exe"));
            shell.open_result = Err(CommandError::new(ErrorKind::Io, "no Settings"));
            let error = windows::make_default(&shell).unwrap_err();
            assert_eq!(error.message, "no Settings");
            assert_eq!(
                *shell.opened.borrow(),
                vec!["ms-settings:defaultapps".to_owned()]
            );
        }
    }

    mod linux_logic {
        use std::ffi::OsString;

        use super::*;
        use crate::default_app::linux::{self, XdgMime, XdgMimeError};

        struct FakeXdgMime {
            default: RefCell<String>,
            query: Option<XdgMimeError>,
            set: Option<XdgMimeError>,
            calls: RefCell<Vec<Vec<String>>>,
        }

        impl FakeXdgMime {
            fn new(default: &str) -> Self {
                Self {
                    default: RefCell::new(default.to_owned()),
                    query: None,
                    set: None,
                    calls: RefCell::new(Vec::new()),
                }
            }
        }

        impl XdgMime for FakeXdgMime {
            fn run(&self, args: &[&str]) -> Result<String, XdgMimeError> {
                self.calls
                    .borrow_mut()
                    .push(args.iter().map(|arg| arg.to_string()).collect());
                if args.first() == Some(&"query") {
                    match &self.query {
                        Some(e) => Err(e.clone()),
                        None => Ok(format!("{}\n", self.default.borrow())),
                    }
                } else {
                    if let Some(e) = &self.set {
                        return Err(e.clone());
                    }
                    *self.default.borrow_mut() = args[1].to_owned();
                    Ok(String::new())
                }
            }
        }

        /// A data folder with `applications/Smart Beat.desktop` in it.
        fn installed() -> tempfile::TempDir {
            let dir = tempfile::tempdir().unwrap();
            fs::create_dir_all(dir.path().join("applications")).unwrap();
            fs::write(
                dir.path().join("applications/Smart Beat.desktop"),
                "[Desktop Entry]\n",
            )
            .unwrap();
            dir
        }

        fn os(text: &str) -> Option<OsString> {
            Some(OsString::from(text))
        }

        #[test]
        fn data_dirs_follow_the_xdg_variables() {
            assert_eq!(
                linux::data_dirs(
                    os("/data/home"),
                    os("/home/me"),
                    os("/opt/share:/usr/share")
                ),
                vec![
                    PathBuf::from("/data/home"),
                    PathBuf::from("/opt/share"),
                    PathBuf::from("/usr/share"),
                ]
            );
        }

        #[test]
        fn data_dirs_default_when_unset_empty_or_relative() {
            let defaults = vec![
                PathBuf::from("/home/me/.local/share"),
                PathBuf::from("/usr/local/share"),
                PathBuf::from("/usr/share"),
            ];
            assert_eq!(linux::data_dirs(None, os("/home/me"), None), defaults);
            assert_eq!(linux::data_dirs(os(""), os("/home/me"), os("")), defaults);
            assert_eq!(
                linux::data_dirs(os("relative"), os("/home/me"), os("also/relative")),
                defaults
            );
            assert_eq!(linux::data_dirs(None, None, None), defaults[1..].to_vec());
        }

        #[test]
        fn desktop_file_is_found_in_any_data_dir() {
            let empty = tempfile::tempdir().unwrap();
            let system = installed();
            let dirs = vec![empty.path().to_owned(), system.path().to_owned()];
            assert_eq!(
                linux::find_desktop_file(&dirs),
                Some(system.path().join("applications/Smart Beat.desktop"))
            );
            assert_eq!(linux::find_desktop_file(&dirs[..1]), None);
        }

        #[test]
        fn a_folder_named_like_the_desktop_file_does_not_count() {
            let dir = tempfile::tempdir().unwrap();
            fs::create_dir_all(dir.path().join("applications/Smart Beat.desktop")).unwrap();
            assert_eq!(linux::find_desktop_file(&[dir.path().to_owned()]), None);
        }

        #[test]
        fn xdg_mime_gets_the_exact_arguments() {
            assert_eq!(linux::query_args(), ["query", "default", "audio/midi"]);
            assert_eq!(
                linux::set_args(),
                [
                    "default",
                    "Smart Beat.desktop",
                    "audio/midi",
                    "audio/x-midi"
                ]
            );
        }

        #[test]
        fn the_query_answer_is_parsed() {
            assert!(linux::is_smart_beat("Smart Beat.desktop\n"));
            assert!(linux::is_smart_beat("  Smart Beat.desktop  "));
            assert!(linux::is_smart_beat("Smart Beat.desktop;vlc.desktop;"));
            assert!(!linux::is_smart_beat("vlc.desktop\n"));
            assert!(!linux::is_smart_beat("vlc.desktop;Smart Beat.desktop"));
            assert!(!linux::is_smart_beat("smart beat.desktop"));
            assert!(!linux::is_smart_beat(""));
        }

        #[test]
        fn status_reads_the_default() {
            let data = installed();
            let dirs = [data.path().to_owned()];
            let state = linux::status(&dirs, &FakeXdgMime::new("Smart Beat.desktop"));
            assert_eq!(
                state,
                MidiDefaultApp {
                    supported: true,
                    is_default: Some(true),
                    opens_settings: false,
                }
            );
            let state = linux::status(&dirs, &FakeXdgMime::new("vlc.desktop"));
            assert_eq!(state.is_default, Some(false));
        }

        #[test]
        fn status_without_the_desktop_file_is_unsupported_and_runs_nothing() {
            let empty = tempfile::tempdir().unwrap();
            let xdg = FakeXdgMime::new("Smart Beat.desktop");
            assert_eq!(
                linux::status(&[empty.path().to_owned()], &xdg),
                MidiDefaultApp::UNSUPPORTED
            );
            assert!(xdg.calls.borrow().is_empty());
        }

        #[test]
        fn status_without_xdg_mime_is_unsupported() {
            let data = installed();
            let mut xdg = FakeXdgMime::new("");
            xdg.query = Some(XdgMimeError::Missing);
            assert_eq!(
                linux::status(&[data.path().to_owned()], &xdg),
                MidiDefaultApp::UNSUPPORTED
            );
        }

        #[test]
        fn a_failed_query_is_unknown() {
            let data = installed();
            let mut xdg = FakeXdgMime::new("");
            xdg.query = Some(XdgMimeError::Failed("no".into()));
            let state = linux::status(&[data.path().to_owned()], &xdg);
            assert!(state.supported);
            assert_eq!(state.is_default, None);
        }

        #[test]
        fn make_default_sets_both_mime_types_and_reads_back() {
            let data = installed();
            let xdg = FakeXdgMime::new("vlc.desktop");
            let state = linux::make_default(&[data.path().to_owned()], &xdg).unwrap();
            assert_eq!(state.is_default, Some(true));
            let calls = xdg.calls.borrow();
            assert_eq!(
                calls[0],
                [
                    "default",
                    "Smart Beat.desktop",
                    "audio/midi",
                    "audio/x-midi"
                ]
            );
            assert_eq!(calls[1], ["query", "default", "audio/midi"]);
        }

        #[test]
        fn make_default_returns_the_set_error_and_reports_nothing_as_default() {
            let data = installed();
            let dirs = [data.path().to_owned()];
            let mut xdg = FakeXdgMime::new("vlc.desktop");
            xdg.set = Some(XdgMimeError::Failed("mimeapps.list is read-only".into()));
            let error = linux::make_default(&dirs, &xdg).unwrap_err();
            assert!(error.message.contains("mimeapps.list is read-only"));
            assert_eq!(linux::status(&dirs, &xdg).is_default, Some(false));
        }

        #[test]
        fn make_default_without_xdg_mime_says_so() {
            let data = installed();
            let mut xdg = FakeXdgMime::new("vlc.desktop");
            xdg.set = Some(XdgMimeError::Missing);
            let error = linux::make_default(&[data.path().to_owned()], &xdg).unwrap_err();
            assert!(error.message.contains("Install xdg-utils"));
        }

        #[test]
        fn make_default_without_the_desktop_file_runs_nothing() {
            let empty = tempfile::tempdir().unwrap();
            let xdg = FakeXdgMime::new("vlc.desktop");
            let error = linux::make_default(&[empty.path().to_owned()], &xdg).unwrap_err();
            assert!(error.message.contains("desktop file"));
            assert!(xdg.calls.borrow().is_empty());
        }
    }
}
