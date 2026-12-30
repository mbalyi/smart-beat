//! Bug reports against a local stand-in for the feedback Worker (docs/feedback.md, #267).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread::JoinHandle;

use serde_json::Value;
use smart_beat_lib::feedback::{BugReport, Diagnostics, Feedback, ReportKind, Submitted};
use tauri::Manager;
use tauri::test::{mock_builder, mock_context, noop_assets};

fn report() -> BugReport {
    BugReport {
        kind: ReportKind::Bug,
        title: "No sound after unplugging".to_owned(),
        description: "Playback stays silent until a restart.".to_owned(),
        steps: "1. Play\n2. Unplug".to_owned(),
        contact: None,
        diagnostics: Diagnostics {
            version: Some("1.4.0".to_owned()),
            errors: vec!["audio:audio (audio_start)".to_owned()],
            ..Diagnostics::default()
        },
    }
}

/// Answers one request with `status` and `body`, and returns what it was sent.
fn worker(status: u16, body: &'static str) -> (String, JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1/report", listener.local_addr().unwrap());
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut data = Vec::new();
        let mut buffer = [0u8; 4096];
        let sent = loop {
            let n = stream.read(&mut buffer).unwrap();
            data.extend_from_slice(&buffer[..n]);
            let text = String::from_utf8_lossy(&data).into_owned();
            if let Some(split) = text.find("\r\n\r\n") {
                let length: usize = text
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|value| value.trim().parse().unwrap())
                    })
                    .unwrap_or(0);
                if data.len() >= split + 4 + length {
                    break text[split + 4..].to_owned();
                }
            }
        };
        write!(
            stream,
            "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        sent
    });
    (url, handle)
}

fn submit(status: u16, body: &'static str) -> (Submitted, Value) {
    let (url, handle) = worker(status, body);
    let outcome = Feedback::new(Some(&url)).submit(&report()).unwrap();
    let sent = serde_json::from_str(&handle.join().unwrap()).unwrap();
    (outcome, sent)
}

#[test]
fn a_filed_report_answers_with_the_issue() {
    let (outcome, sent) = submit(
        201,
        r#"{"url":"https://github.com/mbalyi/smart-beat/issues/300","number":300}"#,
    );
    assert_eq!(
        outcome,
        Submitted::Sent {
            url: "https://github.com/mbalyi/smart-beat/issues/300".to_owned(),
            number: 300
        }
    );
    // Exactly what was reviewed, nothing added.
    assert_eq!(
        sent,
        serde_json::json!({
            "kind": "bug",
            "title": "No sound after unplugging",
            "description": "Playback stays silent until a restart.",
            "steps": "1. Play\n2. Unplug",
            "diagnostics": { "version": "1.4.0", "errors": ["audio:audio (audio_start)"] },
        })
    );
}

#[test]
fn too_many_reports_are_told_apart() {
    assert_eq!(submit(429, "{}").0, Submitted::RateLimited);
}

#[test]
fn a_worker_that_cannot_file_is_unavailable() {
    assert_eq!(submit(503, "{}").0, Submitted::Unavailable);
    assert_eq!(submit(201, "not json").0, Submitted::Unavailable);
    assert_eq!(
        submit(201, r#"{"url":"https://example.com/x","number":1}"#).0,
        Submitted::Unavailable
    );
}

#[test]
fn a_worker_that_cannot_be_reached_is_unavailable() {
    let url = {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}/v1/report", listener.local_addr().unwrap())
    };
    assert_eq!(
        Feedback::new(Some(&url)).submit(&report()).unwrap(),
        Submitted::Unavailable
    );
}

/// `submit_bug_report` takes this state: without it every report fails before it is sent.
#[test]
fn the_app_holds_the_state_the_send_command_takes() {
    let app = smart_beat_lib::setup(mock_builder())
        .build(mock_context(noop_assets()))
        .expect("failed to build app");

    assert!(app.try_state::<Feedback>().is_some());
}
