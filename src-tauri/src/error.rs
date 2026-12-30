//! Errors returned to the webview by IPC commands.

use std::panic::Location;

use serde::{Serialize, Serializer};

use crate::crash_scrub::app_location;

/// Machine-readable error category, serialized in kebab-case so the UI can
/// pick a message without parsing text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorKind {
    /// The file does not exist (or is not a regular file).
    NotFound,
    /// The file extension is not one we open.
    UnsupportedType,
    /// The file is larger than we are willing to load.
    TooLarge,
    /// The extension is fine but the content is not a Guitar Pro file.
    NotAScore,
    /// A mixer settings key that is not a SHA-256 hex digest.
    InvalidKey,
    /// Mixer settings with out-of-range values.
    InvalidSettings,
    /// A menu state the UI sent that can't be shown (e.g. an overlong label).
    InvalidMenuState,
    /// The audio engine or the sound library refused a request (no output
    /// device, a bad SoundFont, an unusable amp model or impulse response).
    Audio,
    /// The file changed on disk (or in the cloud) since it was opened (#187).
    Conflict,
    /// An online-only cloud file did not finish downloading in time (#187).
    DownloadTimeout,
    /// A cloud provider could not be reached (#187).
    Network,
    /// The cloud sign-in expired or was revoked: connect the account again (#187).
    AuthExpired,
    /// A Practice together room code that is not valid (#158).
    InvalidCode,
    /// Any other I/O failure.
    Io,
}

/// Error payload of a failed command: `{ "kind": "not-found", "message": "…" }`.
#[derive(Debug, Clone, Serialize)]
pub struct CommandError {
    pub kind: ErrorKind,
    pub message: String,
    /// The line of the core that made the error, for crash reports (docs/crash-reports.md, #266).
    /// A constant of the program, so it survives a stripped release build. Sent to the UI as
    /// `at`: `src-tauri/src/...:line:column`.
    #[serde(rename = "at", serialize_with = "place")]
    pub made_at: &'static Location<'static>,
}

/// Two errors are the same when they say the same, wherever they were made.
impl PartialEq for CommandError {
    fn eq(&self, other: &Self) -> bool {
        self.kind == other.kind && self.message == other.message
    }
}

impl Eq for CommandError {}

/// `src-tauri/src/...:line:column`, or `null` for a place outside Smart Beat.
fn place<S: Serializer>(at: &&'static Location<'static>, serializer: S) -> Result<S::Ok, S::Error> {
    app_location(at.file())
        .map(|file| {
            let root = if file.starts_with("src/") {
                "src-tauri/"
            } else {
                ""
            };
            format!("{root}{file}:{}:{}", at.line(), at.column())
        })
        .serialize(serializer)
}

impl CommandError {
    #[track_caller]
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            made_at: Location::caller(),
        }
    }
}

/// `map_err` into a [`CommandError`] that remembers the line that asked for it. Passing a helper
/// function to `map_err` would remember the helper (or the standard library) instead.
pub trait OrCommandError<T> {
    fn or_kind(self, kind: ErrorKind) -> Result<T, CommandError>;
}

impl<T, E: Into<String>> OrCommandError<T> for Result<T, E> {
    #[track_caller]
    fn or_kind(self, kind: ErrorKind) -> Result<T, CommandError> {
        match self {
            Ok(value) => Ok(value),
            // Not `map_err`: a closure would not see the caller.
            Err(message) => Err(CommandError::new(kind, message)),
        }
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CommandError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_kind_in_kebab_case_and_the_line_that_made_it() {
        let line = line!() + 1;
        let error = CommandError::new(ErrorKind::NotAScore, "nope");
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(json["kind"], "not-a-score");
        assert_eq!(json["message"], "nope");
        let at = json["at"].as_str().unwrap();
        assert!(
            at.starts_with(&format!("src-tauri/src/error.rs:{line}:")),
            "{at}"
        );
    }

    #[test]
    fn or_kind_remembers_the_line_that_called_it() {
        let failed: Result<(), String> = Err("boom".to_owned());
        let line = line!() + 1;
        let error = failed.or_kind(ErrorKind::Audio).unwrap_err();
        assert_eq!(error, CommandError::new(ErrorKind::Audio, "boom"));
        assert_eq!(error.made_at.line(), line);
        assert!(error.made_at.file().ends_with("error.rs"));
    }

    #[test]
    fn displays_the_message() {
        assert_eq!(
            CommandError::new(ErrorKind::Io, "disk on fire").to_string(),
            "disk on fire"
        );
    }
}
