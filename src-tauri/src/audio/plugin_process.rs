//! Bounded request/reply transport. Even a blocked stdin write is timed out.
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, Command as ProcessCommand, Stdio};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::time::{Duration, Instant};

use super::plugin_wire::Command;
use vst3_host::process_isolation::{
    HostCommand, HostResponse, PROCESS_ISOLATION_PROTOCOL_VERSION,
    PROCESS_ISOLATION_REQUIRED_CAPABILITIES,
};

const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;

pub(super) struct HelperProcess {
    child: Child,
    requests: SyncSender<Vec<u8>>,
    responses: Receiver<Result<HostResponse, String>>,
    dead: bool,
}

impl HelperProcess {
    /// Starts a helper and completes the protocol handshake, which covers its launch time.
    pub fn new(helper: &Path, launch_timeout: Duration) -> Result<Self, String> {
        let mut child = ProcessCommand::new(helper)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // A hosted plugin prints where it likes. Keep those lines instead of
            // throwing them away: a plugin that fails to load usually says why.
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|e| format!("The plugin helper cannot start: {e}"))?;
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let (requests, request_rx) = mpsc::sync_channel::<Vec<u8>>(1);
        let (response_tx, responses) = mpsc::sync_channel(1);
        let spawn = std::thread::Builder::new()
            .name("plugin-pipe".into())
            .spawn(move || {
                while let Ok(bytes) = request_rx.recv() {
                    let result = (|| {
                        stdin.write_all(&bytes).map_err(|e| e.to_string())?;
                        stdin.flush().map_err(|e| e.to_string())?;
                        let mut line = Vec::new();
                        stdout
                            .by_ref()
                            .take(MAX_RESPONSE_BYTES + 1)
                            .read_until(b'\n', &mut line)
                            .map_err(|e| e.to_string())?;
                        if line.is_empty() {
                            return Err("The plugin helper exited".to_string());
                        }
                        if line.len() as u64 > MAX_RESPONSE_BYTES || !line.ends_with(b"\n") {
                            return Err("The plugin helper sent an invalid response".to_string());
                        }
                        serde_json::from_slice(&line).map_err(|e| e.to_string())
                    })();
                    let failed = result.is_err();
                    if response_tx.send(result).is_err() || failed {
                        break;
                    }
                }
            });
        if let Err(e) = spawn {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e.to_string());
        }
        let mut process = Self {
            child,
            requests,
            responses,
            dead: false,
        };
        process.handshake(launch_timeout)?;
        Ok(process)
    }

    /// The helper refuses every command until the host has named its protocol version.
    fn handshake(&mut self, timeout: Duration) -> Result<(), String> {
        let hello = Command::Host(HostCommand::Hello {
            protocol_version: PROCESS_ISOLATION_PROTOCOL_VERSION,
            required_capabilities: PROCESS_ISOLATION_REQUIRED_CAPABILITIES,
        });
        let mismatch = "The plugin helper is from another version of the app";
        match self.send(hello, timeout)? {
            HostResponse::Hello {
                protocol_version,
                capabilities,
            } if protocol_version == PROCESS_ISOLATION_PROTOCOL_VERSION
                && capabilities & PROCESS_ISOLATION_REQUIRED_CAPABILITIES
                    == PROCESS_ISOLATION_REQUIRED_CAPABILITIES =>
            {
                Ok(())
            }
            HostResponse::Error { message } => Err(format!("{mismatch}: {message}")),
            _ => Err(mismatch.into()),
        }
    }

    pub fn send(&mut self, command: Command, timeout: Duration) -> Result<HostResponse, String> {
        if self.dead {
            return Err("The plugin helper stopped responding".into());
        }
        let mut bytes = serde_json::to_vec(&command).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        // An overloaded helper is healthy and did not run the command, so ask again. Past
        // the deadline the refusal goes to the caller and the helper stays alive.
        let started = Instant::now();
        loop {
            match self.exchange(bytes.clone(), timeout)? {
                HostResponse::TransientOverload { retry_after_ms, .. }
                    if started.elapsed() < timeout =>
                {
                    let delay = retry_after_ms.unwrap_or(1).clamp(1, 50);
                    std::thread::sleep(Duration::from_millis(delay.into()));
                }
                response => return Ok(response),
            }
        }
    }

    /// One request and its reply. A transport failure kills the helper for good.
    fn exchange(&mut self, bytes: Vec<u8>, timeout: Duration) -> Result<HostResponse, String> {
        let result = self
            .requests
            .try_send(bytes)
            .map_err(|e| e.to_string())
            .and_then(|()| {
                self.responses
                    .recv_timeout(timeout)
                    .map_err(|_| "The plugin helper timed out or exited".to_string())?
            });
        if result.is_err() {
            self.dead = true;
            let _ = self.child.kill();
        }
        result
    }
}

impl Drop for HelperProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Shell scripts that stand in for a helper.
#[cfg(all(test, unix))]
pub(super) mod fake_helper {
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    use vst3_host::process_isolation::{
        HostResponse, PROCESS_ISOLATION_CAPABILITIES, PROCESS_ISOLATION_PROTOCOL_VERSION,
    };

    pub fn hello() -> String {
        json(&HostResponse::Hello {
            protocol_version: PROCESS_ISOLATION_PROTOCOL_VERSION,
            capabilities: PROCESS_ISOLATION_CAPABILITIES,
        })
    }

    pub fn json(response: &HostResponse) -> String {
        serde_json::to_string(response).unwrap()
    }

    /// Writes a helper that answers each line with the `case` arms given.
    pub fn write(dir: &Path, arms: &str) -> PathBuf {
        let path = dir.join("helper.sh");
        let script =
            format!("#!/bin/sh\nwhile read -r line; do\ncase \"$line\" in\n{arms}\nesac\ndone\n");
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        // Linux refuses to run a file while a concurrently forked child still holds it
        // open for writing.
        while std::process::Command::new(&path)
            .stdin(std::process::Stdio::null())
            .status()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::ExecutableFileBusy)
        {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        path
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::plugin_wire::AudioCommand;
    use super::*;

    const TIMEOUT: Duration = Duration::from_secs(10);

    fn command() -> Command {
        Command::Audio(AudioCommand::ProcessShared { frames: 1 })
    }

    fn success() -> String {
        fake_helper::json(&HostResponse::Success {
            message: "done".into(),
        })
    }

    #[test]
    fn a_new_helper_is_greeted_before_any_command() {
        let dir = tempfile::tempdir().unwrap();
        // Like the real helper: anything ahead of `Hello` ends the process.
        let helper = fake_helper::write(
            dir.path(),
            &format!(
                "*Hello*) greeted=1; echo '{}' ;;\n\
                 *) [ -n \"$greeted\" ] || exit 1; echo '{}' ;;",
                fake_helper::hello(),
                success()
            ),
        );
        let mut process = HelperProcess::new(&helper, TIMEOUT).unwrap();
        assert!(matches!(
            process.send(command(), TIMEOUT),
            Ok(HostResponse::Success { .. })
        ));
    }

    #[test]
    fn a_helper_of_another_version_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let old = fake_helper::json(&HostResponse::Error {
            message: "Invalid command".into(),
        });
        let helper = fake_helper::write(dir.path(), &format!("*) echo '{old}' ;;"));
        let error = HelperProcess::new(&helper, TIMEOUT).err().unwrap();
        assert!(error.contains("another version"), "{error}");
    }

    #[test]
    fn an_overloaded_helper_is_asked_again_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let overload = fake_helper::json(&HostResponse::TransientOverload {
            message: "busy".into(),
            retry_after_ms: Some(1),
        });
        let helper = fake_helper::write(
            dir.path(),
            &format!(
                "*Hello*) echo '{}' ;;\n\
                 *) if [ -n \"$busy\" ]; then echo '{}'; else busy=1; echo '{overload}'; fi ;;",
                fake_helper::hello(),
                success()
            ),
        );
        let mut process = HelperProcess::new(&helper, TIMEOUT).unwrap();
        assert!(matches!(
            process.send(command(), TIMEOUT),
            Ok(HostResponse::Success { .. })
        ));
    }
}
