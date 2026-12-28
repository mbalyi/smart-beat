/**
 * The one-time question "Open MIDI files with Smart Beat?" (#288): asked once, on a start where
 * Smart Beat can set the default and is not the default yet. Any answer (Make default, Not now,
 * Escape, the close button) is remembered here, and the question never comes back. Settings ›
 * Open MIDI files with Smart Beat stays available for later.
 */
import type { MidiDefaultApp } from "@/lib/tauri";

/** Where the answer is remembered (per user, in the webview). */
export const MIDI_DEFAULT_PROMPT_KEY = "smart-beat:midi-default-prompt";

/** What the user answered: made Smart Beat the default, or not now (Escape and close count). */
export type MidiDefaultAnswer = "make-default" | "not-now";

/** Whether the question was answered on an earlier start (or cannot be remembered). */
export function midiDefaultPromptAnswered(): boolean {
  try {
    return localStorage.getItem(MIDI_DEFAULT_PROMPT_KEY) !== null;
  } catch {
    // Without storage the answer could not be kept either: never ask, so it cannot repeat.
    return true;
  }
}

export function rememberMidiDefaultAnswer(answer: MidiDefaultAnswer): void {
  try {
    localStorage.setItem(MIDI_DEFAULT_PROMPT_KEY, answer);
  } catch {
    // Not remembered: nothing else to do.
  }
}

/** Whether the system state calls for the question: Smart Beat can set it and is not the default. */
export function offersMidiDefault(state: MidiDefaultApp | null): boolean {
  return state !== null && state.supported && state.isDefault === false;
}

/**
 * Nothing else is on screen at start-up: the splash has gone and no other window (What's new,
 * the update dialog, a tour card, a quit question…) is open.
 */
export function startupIsQuiet(doc: Document = document): boolean {
  if (doc.getElementById("splash")) return false;
  return doc.querySelector('[role="dialog"], [role="alertdialog"]') === null;
}
