import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  AUDIO_BUFFER_SIZE_STORAGE_KEY,
  AUDIO_OUTPUT_STORAGE_KEY,
  readAudioBufferSize,
  readAudioOutput,
  storeAudioBufferSize,
  storeAudioOutput,
  useAudioBufferSize,
  useAudioOutput,
} from "@/lib/audio/output";

describe("audio output and buffer size settings", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("defaults to system output and automatic buffer size", () => {
    expect(readAudioOutput()).toBeNull();
    expect(readAudioBufferSize()).toBeNull();
  });

  it("remembers the chosen output device and updates hooks", () => {
    const { result } = renderHook(() => useAudioOutput());
    expect(result.current).toBeNull();

    act(() => storeAudioOutput("Volt 1"));
    expect(result.current).toBe("Volt 1");
    expect(readAudioOutput()).toBe("Volt 1");
    expect(localStorage.getItem(AUDIO_OUTPUT_STORAGE_KEY)).toBe("Volt 1");

    act(() => storeAudioOutput(null));
    expect(result.current).toBeNull();
    expect(localStorage.getItem(AUDIO_OUTPUT_STORAGE_KEY)).toBeNull();
  });

  it("remembers valid buffer sizes and ignores invalid stored values", () => {
    const { result } = renderHook(() => useAudioBufferSize());
    expect(result.current).toBeNull();

    act(() => storeAudioBufferSize(64));
    expect(result.current).toBe(64);
    expect(readAudioBufferSize()).toBe(64);
    expect(localStorage.getItem(AUDIO_BUFFER_SIZE_STORAGE_KEY)).toBe("64");

    act(() => storeAudioBufferSize(null));
    expect(result.current).toBeNull();
    expect(localStorage.getItem(AUDIO_BUFFER_SIZE_STORAGE_KEY)).toBeNull();

    localStorage.setItem(AUDIO_BUFFER_SIZE_STORAGE_KEY, "999");
    expect(readAudioBufferSize()).toBeNull();
  });
});
