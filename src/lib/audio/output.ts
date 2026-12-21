/**
 * The audio output device and I/O buffer size used by the native audio engine (desktop app only).
 * One choice for the whole app, made in Settings; applied immediately and before the engine starts.
 */
import { useSyncExternalStore } from "react";

export const AUDIO_OUTPUT_STORAGE_KEY = "smart-beat:audio-output";
export const AUDIO_BUFFER_SIZE_STORAGE_KEY = "smart-beat:audio-buffer-size";

/** Buffer sizes offered in Settings (frames). Smaller values lower latency on fast interfaces. */
export const AUDIO_BUFFER_SIZES = [64, 128, 256, 512] as const;
export type AudioBufferSize = (typeof AUDIO_BUFFER_SIZES)[number];

const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readRawOutput(): string | null {
  try {
    const raw = localStorage.getItem(AUDIO_OUTPUT_STORAGE_KEY);
    return raw && raw.trim() ? raw : null;
  } catch {
    return null;
  }
}

/** The chosen output device name, or null for the system's default output. */
export function readAudioOutput(): string | null {
  return readRawOutput();
}

/** Chooses an output device for the native engine; null goes back to the system's default. */
export function storeAudioOutput(device: string | null) {
  try {
    const trimmed = device?.trim() ?? "";
    if (trimmed) localStorage.setItem(AUDIO_OUTPUT_STORAGE_KEY, trimmed);
    else localStorage.removeItem(AUDIO_OUTPUT_STORAGE_KEY);
  } catch {
    // Not remembered: the system's default output is used.
  }
  notify();
}

/** The chosen output device (null: the system's default), kept up to date. */
export function useAudioOutput(): string | null {
  return useSyncExternalStore(subscribe, readRawOutput, () => null);
}

function readRawBufferSize(): string | null {
  try {
    return localStorage.getItem(AUDIO_BUFFER_SIZE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function parseBufferSize(raw: string | null): AudioBufferSize | null {
  if (!raw) return null;
  const frames = Number(raw);
  return (AUDIO_BUFFER_SIZES as readonly number[]).includes(frames)
    ? (frames as AudioBufferSize)
    : null;
}

/** Explicit I/O buffer size in frames, or null for automatic (128 while monitoring, 256 otherwise). */
export function readAudioBufferSize(): AudioBufferSize | null {
  return parseBufferSize(readRawBufferSize());
}

/** Sets the I/O buffer size in frames; null returns to automatic. */
export function storeAudioBufferSize(frames: AudioBufferSize | null) {
  try {
    if (frames === null) localStorage.removeItem(AUDIO_BUFFER_SIZE_STORAGE_KEY);
    else localStorage.setItem(AUDIO_BUFFER_SIZE_STORAGE_KEY, String(frames));
  } catch {
    // Not remembered: automatic buffer size is used.
  }
  notify();
}

/** The chosen I/O buffer size (null: automatic), kept up to date. */
export function useAudioBufferSize(): AudioBufferSize | null {
  return parseBufferSize(useSyncExternalStore(subscribe, readRawBufferSize, () => null));
}
