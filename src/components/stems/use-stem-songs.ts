import { useEffect, useState } from "react";

import { errorText } from "@/lib/errors";
import { deleteStemSong, listStemSongs, type StemSong } from "@/lib/tauri";

/**
 * The separated songs of this computer. Nothing is listed in a browser, which has no library,
 * or while `enabled` is false.
 */
export function useStemSongs(enabled: boolean) {
  const [songs, setSongs] = useState<StemSong[]>([]);
  const [error, setError] = useState("");
  // Whether the library list has been read: until then a song that is not in it is not gone.
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    listStemSongs().then(
      (list) => {
        if (!alive) return;
        setSongs(list);
        setLoaded(true);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [enabled]);

  const remove = async (song: StemSong) => {
    setError("");
    try {
      await deleteStemSong(song.id);
      setSongs((list) => list.filter((item) => item.id !== song.id));
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  return { songs: enabled ? songs : [], loaded: enabled && loaded, remove, error };
}
