//! Bug reports and feedback from inside the app (docs/feedback.md, #267).
//!
//! The report goes to the feedback Worker (`feedback/`), which files it as a public GitHub issue.
//! When the Worker cannot be reached, or the build has no address for it, the user can open a
//! prefilled issue in the browser instead. Nothing is sent before the user presses Send, and
//! nothing is added to what the dialog showed them.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime, State, Url};
use tauri_plugin_opener::OpenerExt;

use crate::error::{CommandError, ErrorKind};

/// Where reports are sent. Set when the release pipeline builds the app; builds without it
/// (development, pull requests, forks) only offer the browser.
pub const ENDPOINT: Option<&str> = option_env!("SMART_BEAT_FEEDBACK_URL");

/// The only addresses a report leads to.
const ISSUES: &str = "https://github.com/mbalyi/smart-beat/issues/";
const TIMEOUT: Duration = Duration::from_secs(15);
/// GitHub refuses a longer address than about this.
const MAX_PAGE_URL: usize = 7_500;

pub const MAX_TITLE: usize = 120;
pub const MIN_TITLE: usize = 5;
pub const MAX_TEXT: usize = 4_000;
pub const MIN_DESCRIPTION: usize = 10;
pub const MAX_CONTACT: usize = 254;
const MAX_ERRORS: usize = 10;
const MAX_ERROR_LINE: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReportKind {
    Bug,
    Idea,
    Other,
}

/// What the user kept of the diagnostics. A field that is absent was removed in the dialog.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Diagnostics {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tauri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_engine: Option<String>,
    /// `<area>:<kind> (<command>)` of the last failures.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sentry_event_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BugReport {
    pub kind: ReportKind,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub steps: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contact: Option<String>,
    #[serde(default)]
    pub diagnostics: Diagnostics,
}

/// What became of a report. Not an error: the dialog has an answer for each.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum Submitted {
    Sent {
        url: String,
        number: u64,
    },
    /// Too many reports from this address, or in total today.
    RateLimited,
    /// No address in this build, no connection, or the Worker could not file it.
    Unavailable,
}

#[derive(Deserialize)]
struct Filed {
    url: String,
    number: u64,
}

fn invalid(message: &str) -> CommandError {
    CommandError::new(ErrorKind::InvalidSettings, message)
}

fn within(text: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&text.trim().chars().count())
}

/// The same limits as the dialog and the Worker.
pub fn validate(report: &BugReport) -> Result<(), CommandError> {
    if !within(&report.title, MIN_TITLE, MAX_TITLE) {
        return Err(invalid("The title is too short or too long."));
    }
    if !within(&report.description, MIN_DESCRIPTION, MAX_TEXT) {
        return Err(invalid("The description is too short or too long."));
    }
    if !within(&report.steps, 0, MAX_TEXT) {
        return Err(invalid("The steps are too long."));
    }
    if let Some(contact) = &report.contact
        && !(contact.contains('@') && within(contact, 3, MAX_CONTACT))
    {
        return Err(invalid("The e-mail address is not valid."));
    }
    let errors = &report.diagnostics.errors;
    if errors.len() > MAX_ERRORS || errors.iter().any(|e| e.len() > MAX_ERROR_LINE) {
        return Err(invalid("The diagnostics are too large."));
    }
    Ok(())
}

/// Sends reports to the Worker. Stored as Tauri state.
#[derive(Debug, Clone)]
pub struct Feedback {
    endpoint: Option<String>,
}

impl Feedback {
    /// `endpoint` is `None` in builds without an address.
    pub fn new(endpoint: Option<&str>) -> Self {
        Self {
            endpoint: endpoint
                .map(str::trim)
                .filter(|e| !e.is_empty())
                .map(str::to_owned),
        }
    }

    pub fn submit(&self, report: &BugReport) -> Result<Submitted, CommandError> {
        validate(report)?;
        let Some(endpoint) = self.endpoint.as_deref() else {
            return Ok(Submitted::Unavailable);
        };
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(TIMEOUT))
            .http_status_as_error(false)
            .build()
            .into();
        let Ok(mut response) = agent.post(endpoint).send_json(report) else {
            return Ok(Submitted::Unavailable);
        };
        Ok(match response.status().as_u16() {
            429 => Submitted::RateLimited,
            200 | 201 => match response.body_mut().read_json::<Filed>() {
                // Never a link elsewhere, whatever the answer says.
                Ok(filed) if filed.url.starts_with(ISSUES) => Submitted::Sent {
                    url: filed.url,
                    number: filed.number,
                },
                _ => Submitted::Unavailable,
            },
            _ => Submitted::Unavailable,
        })
    }
}

/// The address of a prefilled "new issue" page. A text too long for an address is cut.
pub fn issue_page_url(kind: ReportKind, title: &str, body: &str) -> String {
    let labels = match kind {
        ReportKind::Bug => "user-report,bug",
        ReportKind::Idea => "user-report,enhancement",
        ReportKind::Other => "user-report",
    };
    let title: String = title.chars().take(MAX_TITLE).collect();
    let mut kept = body.chars().count();
    loop {
        let mut text: String = body.chars().take(kept).collect();
        if kept < body.chars().count() {
            text.push_str("\n\n(cut to fit the address: please paste the rest)");
        }
        let url = Url::parse_with_params(
            &format!("{ISSUES}new"),
            [
                ("title", title.as_str()),
                ("body", &text),
                ("labels", labels),
            ],
        )
        .map(String::from)
        .unwrap_or_else(|_| format!("{ISSUES}new"));
        if url.len() <= MAX_PAGE_URL || kept == 0 {
            return url;
        }
        kept = kept * 9 / 10;
    }
}

/// Sends the report the user reviewed.
#[tauri::command]
pub async fn submit_bug_report(
    feedback: State<'_, Feedback>,
    report: BugReport,
) -> Result<Submitted, CommandError> {
    let feedback = feedback.inner().clone();
    tauri::async_runtime::spawn_blocking(move || feedback.submit(&report))
        .await
        .map_err(|e| CommandError::new(ErrorKind::Io, format!("The report was not sent: {e}")))?
}

/// Opens the prefilled issue in the browser: the way without the Worker (a GitHub account is
/// needed).
#[tauri::command]
pub fn open_bug_report_page<R: Runtime>(
    app: AppHandle<R>,
    kind: ReportKind,
    title: String,
    body: String,
) -> Result<(), CommandError> {
    app.opener()
        .open_url(issue_page_url(kind, &title, &body), None::<&str>)
        .map_err(|e| CommandError::new(ErrorKind::Io, format!("The browser did not open: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report() -> BugReport {
        BugReport {
            kind: ReportKind::Bug,
            title: "No sound after unplugging".to_owned(),
            description: "Playback stays silent until a restart.".to_owned(),
            steps: String::new(),
            contact: None,
            diagnostics: Diagnostics::default(),
        }
    }

    #[test]
    fn a_complete_report_is_valid() {
        assert!(validate(&report()).is_ok());
        let with_contact = BugReport {
            contact: Some("me@example.com".to_owned()),
            ..report()
        };
        assert!(validate(&with_contact).is_ok());
    }

    #[test]
    fn limits_are_checked() {
        for bad in [
            BugReport {
                title: "  hi  ".to_owned(),
                ..report()
            },
            BugReport {
                title: "x".repeat(MAX_TITLE + 1),
                ..report()
            },
            BugReport {
                description: "short".to_owned(),
                ..report()
            },
            BugReport {
                steps: "x".repeat(MAX_TEXT + 1),
                ..report()
            },
            BugReport {
                contact: Some("nobody".to_owned()),
                ..report()
            },
            BugReport {
                diagnostics: Diagnostics {
                    errors: vec!["audio:audio".to_owned(); MAX_ERRORS + 1],
                    ..Diagnostics::default()
                },
                ..report()
            },
        ] {
            assert_eq!(
                validate(&bad).unwrap_err().kind,
                ErrorKind::InvalidSettings,
                "{bad:?}"
            );
        }
    }

    #[test]
    fn without_an_address_a_report_is_unavailable() {
        for endpoint in [None, Some(""), Some("  ")] {
            assert_eq!(
                Feedback::new(endpoint).submit(&report()).unwrap(),
                Submitted::Unavailable
            );
        }
    }

    #[test]
    fn removed_diagnostics_are_not_in_the_request() {
        let json = serde_json::to_string(&report()).unwrap();
        assert!(json.contains("\"diagnostics\":{}"), "{json}");
        assert!(!json.contains("contact"), "{json}");
    }

    #[test]
    fn the_page_address_carries_the_report() {
        let url = issue_page_url(ReportKind::Idea, "A title & more", "Line one\n#2 @someone");
        let url = Url::parse(&url).unwrap();
        assert_eq!(url.host_str(), Some("github.com"));
        assert_eq!(url.path(), "/mbalyi/smart-beat/issues/new");
        let params: Vec<(String, String)> = url.query_pairs().into_owned().collect();
        assert_eq!(
            params,
            [
                ("title", "A title & more"),
                ("body", "Line one\n#2 @someone"),
                ("labels", "user-report,enhancement"),
            ]
            .map(|(k, v)| (k.to_owned(), v.to_owned()))
        );
    }

    #[test]
    fn a_long_body_is_cut_to_fit_the_address() {
        let url = issue_page_url(ReportKind::Other, "Long", &"é ".repeat(4_000));
        assert!(url.len() <= MAX_PAGE_URL);
        assert!(url.contains("cut+to+fit"), "{url}");
    }
}
