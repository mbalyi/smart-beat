//! The songs the user starred (#279): tabs by their path, separated songs by their library id.
//! Stored as `favourites.json` next to `recent.json` and never rotated out. Starring a separated
//! song pins it in the stem library so the cache never evicts it; unstarring takes that pin
//! away again, but never a pin the song had before (an opened `.sbstems` file pins its song).

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::error::{CommandError, ErrorKind};
use crate::stems::StemStore;

/// File name of the list inside the app data folder.
pub const FILE_NAME: &str = "favourites.json";

/// Event sent to the webview when the favourites changed; the payload is the new list.
pub const FAVOURITES_CHANGED_EVENT: &str = "favourites-changed";

/// One starred song. Mirrored by `Favourite` in `src/lib/tauri.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Favourite {
    /// A tab (a local path or a cloud item).
    Tab { path: String },
    /// A separated song of the stem library.
    Stem { id: String },
}

impl Favourite {
    fn is_valid(&self) -> bool {
        match self {
            Self::Tab { path } => !path.is_empty(),
            Self::Stem { id } => !id.is_empty(),
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    items: Vec<Favourite>,
    /// Separated songs that were pinned because they were starred (unstarring unpins them).
    #[serde(default)]
    pinned_stems: Vec<String>,
}

/// Registers the store in the app data folder unless one is managed already (tests use their own).
pub fn ensure_store<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<()> {
    use tauri::Manager;
    if app.try_state::<FavouritesStore>().is_none() {
        app.manage(FavouritesStore::new(app.path().app_data_dir()?));
    }
    Ok(())
}

/// Reads and writes the favourites. Stored as Tauri state.
#[derive(Debug, Clone)]
pub struct FavouritesStore {
    path: PathBuf,
    /// Held across each read-modify-write: `set_favourite` runs on the async command pool, and
    /// two stars toggled at once must not both read the old list (one would be lost).
    lock: Arc<Mutex<()>>,
}

impl FavouritesStore {
    /// `dir` is created on the first save.
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self {
            path: dir.into().join(FILE_NAME),
            lock: Arc::default(),
        }
    }

    fn read(&self) -> Stored {
        let Ok(json) = fs::read_to_string(&self.path) else {
            return Stored::default();
        };
        match serde_json::from_str::<Stored>(&json) {
            Ok(mut stored) => {
                stored.items.retain(Favourite::is_valid);
                let mut seen = std::collections::HashSet::new();
                stored.items.retain(|item| seen.insert(item.clone()));
                stored
            }
            Err(error) => {
                eprintln!("ignoring favourites {}: {error}", self.path.display());
                Stored::default()
            }
        }
    }

    /// The starred songs, the most recently starred first. A damaged file reads as empty.
    pub fn load(&self) -> Vec<Favourite> {
        self.read().items
    }

    /// Stars (`on`) or unstars `item` and returns the new list. A separated song is pinned in
    /// `stems` while it is starred (when it is in the library and was not pinned already).
    pub fn set(
        &self,
        item: &Favourite,
        on: bool,
        stems: Option<&StemStore>,
    ) -> Result<Vec<Favourite>, CommandError> {
        if !item.is_valid() {
            return Err(CommandError::new(
                ErrorKind::NotFound,
                "The song to star has no path or id.",
            ));
        }
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let mut stored = self.read();
        let had = stored.items.contains(item);
        if on && !had {
            stored.items.insert(0, item.clone());
            if let (Favourite::Stem { id }, Some(stems)) = (item, stems)
                && stems.get(id).is_some_and(|song| !song.pinned)
                && stems.pin(id, true).is_ok()
            {
                stored.pinned_stems.retain(|p| p != id);
                stored.pinned_stems.push(id.clone());
            }
        } else if !on && had {
            stored.items.retain(|existing| existing != item);
            if let Favourite::Stem { id } = item
                && stored.pinned_stems.contains(id)
            {
                stored.pinned_stems.retain(|p| p != id);
                if let Some(stems) = stems {
                    // A song that is gone has no pin to take away.
                    let _ = stems.pin(id, false);
                }
            }
        } else {
            return Ok(stored.items);
        }
        stored.version = 1;
        self.save(&stored)?;
        Ok(stored.items)
    }

    /// Saves atomically: a crash mid-write never leaves a torn file.
    fn save(&self, stored: &Stored) -> Result<(), CommandError> {
        let dir = self.path.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(dir).map_err(|e| io_error(&e))?;
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| io_error(&e))?;
        serde_json::to_writer_pretty(&mut file, stored)
            .map_err(io::Error::from)
            .and_then(|()| file.flush())
            .map_err(|e| io_error(&e))?;
        file.persist(&self.path).map_err(|e| io_error(&e.error))?;
        Ok(())
    }
}

#[track_caller]
fn io_error(error: &io::Error) -> CommandError {
    CommandError::new(
        ErrorKind::Io,
        format!("The favourites could not be saved: {error}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, FavouritesStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = FavouritesStore::new(dir.path().join("nested"));
        (dir, store)
    }

    fn tab(path: &str) -> Favourite {
        Favourite::Tab { path: path.into() }
    }

    #[test]
    fn starts_empty_and_stars_newest_first() {
        let (_dir, store) = store();
        assert!(store.load().is_empty());
        store.set(&tab("/a.gp5"), true, None).unwrap();
        let list = store
            .set(&Favourite::Stem { id: "s1".into() }, true, None)
            .unwrap();
        assert_eq!(list, [Favourite::Stem { id: "s1".into() }, tab("/a.gp5")]);
        assert_eq!(store.load(), list);
    }

    #[test]
    fn starring_twice_keeps_one_and_unstarring_removes_it() {
        let (_dir, store) = store();
        store.set(&tab("/a.gp5"), true, None).unwrap();
        assert_eq!(store.set(&tab("/a.gp5"), true, None).unwrap().len(), 1);
        assert!(store.set(&tab("/a.gp5"), false, None).unwrap().is_empty());
        assert!(
            store
                .set(&tab("/missing.gp5"), false, None)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn is_never_rotated_out() {
        let (_dir, store) = store();
        for n in 0..25 {
            store.set(&tab(&format!("/s{n}.gp5")), true, None).unwrap();
        }
        let list = store.load();
        assert_eq!(list.len(), 25);
        assert_eq!(list[0], tab("/s24.gp5"));
    }

    #[test]
    fn the_file_holds_kinds_and_survives_a_new_store() {
        let (dir, store) = store();
        store.set(&tab("/a.gp5"), true, None).unwrap();
        store
            .set(&Favourite::Stem { id: "abc".into() }, true, None)
            .unwrap();
        let json = fs::read_to_string(dir.path().join("nested").join(FILE_NAME)).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(
            value["items"],
            serde_json::json!([{ "kind": "stem", "id": "abc" }, { "kind": "tab", "path": "/a.gp5" }])
        );
        let again = FavouritesStore::new(dir.path().join("nested"));
        assert_eq!(again.load(), store.load());
    }

    #[test]
    fn rejects_an_empty_item_and_reads_a_damaged_file_as_empty() {
        let (_dir, store) = store();
        assert_eq!(
            store.set(&tab(""), true, None).unwrap_err().kind,
            ErrorKind::NotFound
        );
        fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        fs::write(&store.path, "{not json").unwrap();
        assert!(store.load().is_empty());
        assert_eq!(store.set(&tab("/a.gp5"), true, None).unwrap().len(), 1);
    }

    /// A stem library in `dir` holding the song `id` (pinned or not).
    fn stems_with(dir: &Path, id: &str, pinned: bool) -> StemStore {
        use crate::separation::StemKind;
        use crate::stems::{StemEngine, StemInfo, StemSong};
        let stems = StemStore::new(dir.join("stems"));
        let staging = stems.staging(id).unwrap();
        fs::write(staging.path().join("other.wav"), [0u8; 4]).unwrap();
        let song = StemSong {
            id: id.into(),
            name: "x".into(),
            duration_seconds: 1.0,
            sample_rate: 44_100,
            engine: StemEngine::Fast,
            strong_drums: false,
            stems: vec![StemInfo {
                kind: StemKind::Other,
                bytes: 4,
            }],
            mono: false,
            skipped: vec![],
            panned_share: 0.0,
            bytes: 4,
            created_at_ms: 1,
            pinned,
            last_opened: None,
            saved_path: None,
            has_original: false,
            tempo: None,
        };
        stems.commit(staging, &song).unwrap();
        stems
    }

    #[test]
    fn stars_toggled_at_the_same_time_are_all_kept() {
        let (_dir, store) = store();
        let threads: Vec<_> = (0..16)
            .map(|n| {
                let store = store.clone();
                std::thread::spawn(move || store.set(&tab(&format!("/s{n}.gp5")), true, None))
            })
            .collect();
        for thread in threads {
            thread.join().unwrap().unwrap();
        }
        assert_eq!(store.load().len(), 16);
    }

    const ID: &str = "0123456789abcdef";

    #[test]
    fn starring_a_separated_song_pins_it_and_unstarring_unpins_it() {
        let (dir, store) = store();
        let stems = stems_with(dir.path(), ID, false);
        let item = Favourite::Stem { id: ID.into() };
        store.set(&item, true, Some(&stems)).unwrap();
        assert!(stems.get(ID).unwrap().pinned);
        store.set(&item, false, Some(&stems)).unwrap();
        assert!(!stems.get(ID).unwrap().pinned);
    }

    #[test]
    fn unstarring_keeps_a_pin_the_song_had_before() {
        let (dir, store) = store();
        let stems = stems_with(dir.path(), ID, true);
        let item = Favourite::Stem { id: ID.into() };
        store.set(&item, true, Some(&stems)).unwrap();
        store.set(&item, false, Some(&stems)).unwrap();
        assert!(stems.get(ID).unwrap().pinned);
    }

    #[test]
    fn a_separated_song_that_is_gone_can_still_be_unstarred() {
        let (dir, store) = store();
        let stems = stems_with(dir.path(), ID, false);
        let item = Favourite::Stem { id: ID.into() };
        store.set(&item, true, Some(&stems)).unwrap();
        stems.delete(ID).unwrap();
        assert!(store.set(&item, false, Some(&stems)).unwrap().is_empty());
    }
}
