import audioToTab from "@/assets/features/audio-to-tab.png";
import audioTracksEditing from "@/assets/features/audio-tracks-editing.png";
import cloudSync from "@/assets/features/cloud-sync.png";
import humToAccompaniment from "@/assets/features/hum-to-accompaniment.png";
import learningMode from "@/assets/features/learning-mode.png";
import openPlayAndPractice from "@/assets/features/open-play-and-practice.png";
import practiceTogether from "@/assets/features/practice-together.png";
import recordToTab from "@/assets/features/record-to-tab.png";
import speechToTab from "@/assets/features/speech-to-tab.png";
import stemSeparation from "@/assets/features/stem-separation.png";
import writeTabsAndScores from "@/assets/features/write-tabs-and-scores.png";
import { RECORD_TO_TAB_LIMITS } from "@/components/record-to-tab-notes";
import { STEM_SEPARATION_LIMITS } from "@/components/stems/stem-labels";

/** Feature highlights (available and upcoming) shown on the welcome screen, in this order. */
export interface Feature {
  title: string;
  /** The artwork: it already shows the title, so the card gives the title to screen readers only. */
  image: string;
  badge: string;
  status: "available" | "beta" | "soon";
  description: string;
  /** A list under the description, for a feature that is a set of tools. */
  items?: readonly string[];
  /** What the feature can't do yet: shown in a popup on hover and on focus. */
  limits?: readonly string[];
}

export const FEATURES: readonly Feature[] = [
  {
    title: "Open, play and practice",
    image: openPlayAndPractice,
    badge: "Available",
    status: "available",
    description:
      "View GP3–GP8 songs as tab and standard notation, play them with a cursor, a mixer and a fretboard, and practice with loops, the Speed Trainer, a metronome and count-in.",
  },
  {
    title: "Write tabs and scores",
    image: writeTabsAndScores,
    badge: "Available",
    status: "available",
    description:
      "Write notes on tab or staff with full undo and redo, for guitars, basses, drums and any MIDI instrument, and save to Guitar Pro, MusicXML, MIDI and more.",
  },
  {
    title: "Learning mode",
    image: learningMode,
    badge: "Available",
    status: "available",
    description: "Learn and improve with:",
    items: ["Speed Trainer", "Loops", "Metronome", "Fretboard view", "Follow mode"],
  },
  {
    title: "Audio to tab",
    image: audioToTab,
    badge: "AI · Beta",
    status: "beta",
    description:
      "Drop an audio file and let AI turn it into MIDI and tab, on your computer. Needs a one-time model download.",
  },
  {
    title: "Record to tab",
    image: recordToTab,
    badge: "Beta",
    status: "beta",
    description:
      "Record yourself playing guitar, bass or piano, or use a recording, and get tab or staves you can edit.",
    limits: RECORD_TO_TAB_LIMITS,
  },
  {
    title: "Cloud sync",
    image: cloudSync,
    badge: "Available",
    status: "available",
    description:
      "Link a synced folder or connect Google Drive, OneDrive or Dropbox, then open and save your tabs and scores there.",
  },
  {
    title: "Stem separation",
    image: stemSeparation,
    badge: "Beta",
    status: "beta",
    description:
      "Split a song into drums, bass, vocals and more on your computer, then mute, solo, loop and slow each part. Save the stems to a file or your cloud folder and open them again later, export them as WAV or FLAC files (mixed or one per stem), or add them to a tab as audio tracks. Perfect for covers and practice.",
    limits: STEM_SEPARATION_LIMITS,
  },
  {
    title: "Practice together",
    image: practiceTogether,
    badge: "Available",
    status: "available",
    description:
      "Play the same tab with someone else, in time. Up to ten players on the same network or over the internet start and stop together, and share the metronome, speed and loops. Each of you hears your own sound, and everyone can edit the tab at the same time, see where the others are and share the audio tracks. Bring more tabs into the same session without leaving it. Writing a song together? Edit together lets everyone edit and listen on their own, with a Play together for all of you.",
  },
  {
    title: "Audio tracks & editing",
    image: audioTracksEditing,
    badge: "Available",
    status: "available",
    description:
      "Put audio files, recordings and stems on lanes next to your tracks, in time with the notes: move, trim, split and fade clips, give each lane its own colour, pitch and effects, sync the audio to the score and record plain takes. Add MIDI lanes, edit them in a piano roll or drum grid and record them from a pad controller.",
  },
  {
    title: "Speech to tab",
    image: speechToTab,
    badge: "AI · Coming soon",
    status: "soon",
    description: "Tell the app what you want and let AI generate a few matching tab ideas.",
  },
  {
    title: "Hum to accompaniment",
    image: humToAccompaniment,
    badge: "AI · Coming soon",
    status: "soon",
    description:
      "Hum a melody and get chords plus drum, bass, piano and guitar parts, generated by AI on your own machine.",
  },
];
