//! The most recently opened songs, stored as a JSON list in the app data folder
//! and shown on the welcome screen and in File › Open Recent.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::error::{CommandError, ErrorKind};

/// How many songs are remembered.
pub const MAX_RECENT: usize = 10;

/// File name of the list inside the app data folder.
pub const FILE_NAME: &str = "recent.json";

/// Registers the store in the app data folder unless one is managed already
/// (tests use their own). Called by both the menu builder and the setup hook,
/// whichever runs first.
pub fn ensure_store<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<()> {
    use tauri::Manager;
    if app.try_state::<RecentStore>().is_none() {
        app.manage(RecentStore::new(app.path().app_data_dir()?));
    }
    Ok(())
}

/// Reads and writes the recent files list. Stored as Tauri state.
#[derive(Debug, Clone)]
pub struct RecentStore {
    path: PathBuf,
    /// Held across each read-modify-write (`add`, `remove`), which run on the async command pool:
    /// a tab switch and a save at the same moment must not drop one of the two songs.
    lock: Arc<Mutex<()>>,
}

/// One remembered song: where it is and when it was last opened, saved or switched to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentEntry {
    pub path: String,
    /// Milliseconds since the Unix epoch.
    pub opened_at: u64,
}

/// The file version that has times (`entries`).
const VERSION: u32 = 2;

/// `recent.json`. Version 1 had only `paths`; version 2 adds `version` and `entries` and still
/// writes `paths` (newest first), so an older Smart Beat keeps reading the list.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Stored {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    entries: Option<Vec<RecentEntry>>,
    #[serde(default)]
    paths: Vec<String>,
}

/// Now, in milliseconds since the Unix epoch.
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

impl RecentStore {
    /// `dir` is created on the first save.
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self {
            path: dir.into().join(FILE_NAME),
            lock: Arc::default(),
        }
    }

    /// Remembered paths, most recent first. A damaged file reads as an empty list.
    pub fn load(&self) -> Vec<String> {
        self.load_entries().into_iter().map(|e| e.path).collect()
    }

    /// Remembered songs with the time each was last used, most recent first (at most
    /// [`MAX_RECENT`]). A list without times (version 1, or one an older Smart Beat wrote) gets
    /// the file's modification time for its first song and 1 ms less for each one after it, so
    /// nothing is lost and the order stays.
    pub fn load_entries(&self) -> Vec<RecentEntry> {
        let Ok(json) = fs::read_to_string(&self.path) else {
            return Vec::new();
        };
        let stored = match serde_json::from_str::<Stored>(&json) {
            Ok(stored) => stored,
            Err(error) => {
                eprintln!("ignoring recent files {}: {error}", self.path.display());
                return Vec::new();
            }
        };
        let mut entries = match stored.entries {
            Some(entries) if stored.version.unwrap_or(0) >= VERSION => entries,
            _ => {
                let modified = fs::metadata(&self.path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or_else(now_ms, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
                stored
                    .paths
                    .into_iter()
                    .filter(|p| !p.is_empty())
                    .enumerate()
                    .map(|(index, path)| RecentEntry {
                        path,
                        opened_at: modified.saturating_sub(index as u64),
                    })
                    .collect()
            }
        };
        entries.retain(|e| !e.path.is_empty());
        let mut seen = std::collections::HashSet::new();
        entries.retain(|e| seen.insert(e.path.clone()));
        entries.truncate(MAX_RECENT);
        entries
    }

    /// Moves `path` to the front (adding it if new), stamped with the time now, and returns the
    /// new list of paths.
    pub fn add(&self, path: &str) -> Result<Vec<String>, CommandError> {
        if path.is_empty() {
            return Err(CommandError::new(ErrorKind::NotFound, "The path is empty."));
        }
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let mut entries = self.load_entries();
        entries.retain(|existing| existing.path != path);
        entries.insert(
            0,
            RecentEntry {
                path: path.to_owned(),
                opened_at: now_ms(),
            },
        );
        entries.truncate(MAX_RECENT);
        self.save(&entries)
    }

    /// Forgets `path` (e.g. the file was deleted) and returns the new list.
    pub fn remove(&self, path: &str) -> Result<Vec<String>, CommandError> {
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let mut entries = self.load_entries();
        entries.retain(|existing| existing.path != path);
        self.save(&entries)
    }

    pub fn clear(&self) -> Result<Vec<String>, CommandError> {
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        self.save(&[])
    }

    /// Saves atomically: a crash mid-write never leaves a torn file. Returns the paths.
    fn save(&self, entries: &[RecentEntry]) -> Result<Vec<String>, CommandError> {
        let dir = self.path.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(dir).map_err(|e| io_error(&e))?;
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| io_error(&e))?;
        let paths: Vec<String> = entries.iter().map(|e| e.path.clone()).collect();
        let stored = Stored {
            version: Some(VERSION),
            entries: Some(entries.to_vec()),
            paths: paths.clone(),
        };
        serde_json::to_writer_pretty(&mut file, &stored)
            .map_err(io::Error::from)
            .and_then(|()| file.flush())
            .map_err(|e| io_error(&e))?;
        file.persist(&self.path).map_err(|e| io_error(&e.error))?;
        Ok(paths)
    }
}

#[track_caller]
fn io_error(error: &io::Error) -> CommandError {
    CommandError::new(
        ErrorKind::Io,
        format!("The recent files list could not be saved: {error}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, RecentStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = RecentStore::new(dir.path().join("nested"));
        (dir, store)
    }

    #[test]
    fn starts_empty() {
        let (_dir, store) = store();
        assert!(store.load().is_empty());
    }

    #[test]
    fn songs_added_at_the_same_time_are_all_kept() {
        let (_dir, store) = store();
        let threads: Vec<_> = (0..MAX_RECENT)
            .map(|n| {
                let store = store.clone();
                std::thread::spawn(move || store.add(&format!("/s{n}.gp5")))
            })
            .collect();
        for thread in threads {
            thread.join().unwrap().unwrap();
        }
        assert_eq!(store.load().len(), MAX_RECENT);
    }

    #[test]
    fn newest_first_and_deduplicated() {
        let (_dir, store) = store();
        store.add("/a.gp5").unwrap();
        store.add("/b.gp5").unwrap();
        let list = store.add("/a.gp5").unwrap();
        assert_eq!(list, ["/a.gp5", "/b.gp5"]);
        assert_eq!(store.load(), list);
    }

    #[test]
    fn keeps_only_ten() {
        let (_dir, store) = store();
        for n in 0..15 {
            store.add(&format!("/song{n}.gp5")).unwrap();
        }
        let list = store.load();
        assert_eq!(list.len(), MAX_RECENT);
        assert_eq!(list[0], "/song14.gp5");
        assert_eq!(list[9], "/song5.gp5");
    }

    #[test]
    fn remove_and_clear() {
        let (_dir, store) = store();
        store.add("/a.gp5").unwrap();
        store.add("/b.gp5").unwrap();
        assert_eq!(store.remove("/a.gp5").unwrap(), ["/b.gp5"]);
        assert_eq!(store.remove("/missing.gp5").unwrap(), ["/b.gp5"]);
        assert!(store.clear().unwrap().is_empty());
        assert!(store.load().is_empty());
    }

    #[test]
    fn rejects_an_empty_path() {
        let (_dir, store) = store();
        let error = store.add("").unwrap_err();
        assert_eq!(error.kind, ErrorKind::NotFound);
    }

    #[test]
    fn damaged_files_read_as_empty_and_can_be_overwritten() {
        let (_dir, store) = store();
        fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        fs::write(&store.path, "{not json").unwrap();
        assert!(store.load().is_empty());
        assert_eq!(store.add("/a.gp5").unwrap(), ["/a.gp5"]);
    }

    #[test]
    fn oversized_or_blank_stored_lists_are_trimmed() {
        let (_dir, store) = store();
        fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        let paths: Vec<String> = (0..20).map(|n| format!("/s{n}.gp5")).collect();
        let mut with_blank = vec![String::new()];
        with_blank.extend(paths);
        fs::write(
            &store.path,
            serde_json::to_string(&Stored {
                paths: with_blank,
                ..Stored::default()
            })
            .unwrap(),
        )
        .unwrap();
        let list = store.load();
        assert_eq!(list.len(), MAX_RECENT);
        assert_eq!(list[0], "/s0.gp5");
    }

    /// The file's modification time in ms.
    fn mtime_ms(path: &Path) -> u64 {
        let modified = fs::metadata(path).unwrap().modified().unwrap();
        u64::try_from(
            modified
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis(),
        )
        .unwrap()
    }

    #[test]
    fn a_list_without_times_migrates_with_the_file_time_and_keeps_every_song() {
        let (_dir, store) = store();
        fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        fs::write(&store.path, r#"{"paths":["/a.gp5","/b.gp5","/c.gp5"]}"#).unwrap();
        let modified = mtime_ms(&store.path);
        let entries = store.load_entries();
        let paths: Vec<&str> = entries.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, ["/a.gp5", "/b.gp5", "/c.gp5"]);
        let times: Vec<u64> = entries.iter().map(|e| e.opened_at).collect();
        assert_eq!(times, [modified, modified - 1, modified - 2]);
        assert_eq!(store.load(), ["/a.gp5", "/b.gp5", "/c.gp5"]);
        // The next change writes version 2 with the migrated times of the songs it keeps.
        store.add("/d.gp5").unwrap();
        let entries = store.load_entries();
        assert_eq!(entries[0].path, "/d.gp5");
        assert_eq!(entries[1].opened_at, modified);
        assert_eq!(entries.len(), 4);
    }

    #[test]
    fn add_stamps_the_time_now() {
        let (_dir, store) = store();
        let before = now_ms();
        store.add("/a.gp5").unwrap();
        let after = now_ms();
        let entries = store.load_entries();
        assert_eq!(entries.len(), 1);
        assert!((before..=after).contains(&entries[0].opened_at));
        // Opening it again moves it up with a new time.
        store.add("/b.gp5").unwrap();
        store.add("/a.gp5").unwrap();
        let entries = store.load_entries();
        assert_eq!(entries[0].path, "/a.gp5");
        assert!(entries[0].opened_at >= entries[1].opened_at);
    }

    #[test]
    fn keeps_only_ten_entries_with_times() {
        let (_dir, store) = store();
        for n in 0..12 {
            store.add(&format!("/song{n}.gp5")).unwrap();
        }
        let entries = store.load_entries();
        assert_eq!(entries.len(), MAX_RECENT);
        assert_eq!(entries[0].path, "/song11.gp5");
        assert_eq!(entries[9].path, "/song2.gp5");
    }

    /// An older Smart Beat reads only `paths` (and ignores the fields it does not know).
    #[test]
    fn the_written_file_still_has_the_paths_an_older_version_reads() {
        /// What version 1 read (serde skips the fields it does not know).
        #[derive(Deserialize)]
        struct Old {
            paths: Vec<String>,
        }
        let (_dir, store) = store();
        store.add("/a.gp5").unwrap();
        store.add("/b.gp5").unwrap();
        let json = fs::read_to_string(&store.path).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["version"], 2);
        assert_eq!(value["entries"][0]["path"], "/b.gp5");
        assert!(value["entries"][0]["openedAt"].is_u64());
        assert_eq!(value["paths"], serde_json::json!(["/b.gp5", "/a.gp5"]));
        let old: Old = serde_json::from_str(&json).unwrap();
        assert_eq!(old.paths, ["/b.gp5", "/a.gp5"]);
        // An older version saving over it drops the times; they come back from the file time.
        fs::write(&store.path, r#"{"paths":["/a.gp5","/b.gp5"]}"#).unwrap();
        assert_eq!(store.load(), ["/a.gp5", "/b.gp5"]);
    }
}
