import { getUsageSettings, setUsageSettings, soundFontCounterId, track } from "@/lib/telemetry";
import { mockTauri } from "@/test/tauri";

const tracked = (calls: ReturnType<typeof mockTauri>) =>
  calls.filter((call) => call.cmd === "track_event").map((call) => call.args);

describe("track", () => {
  it("does nothing in a browser", () => {
    expect(() => track("loop_on")).not.toThrow();
  });

  it("sends the event name and nothing else", () => {
    const calls = mockTauri();
    track("loop_on");
    expect(tracked(calls)).toEqual([{ event: "loop_on", format: null }]);
  });

  it("sends a known file format in lower case", () => {
    const calls = mockTauri();
    track("export", "PDF");
    track("open_file", "gp5");
    expect(tracked(calls)).toEqual([
      { event: "export", format: "pdf" },
      { event: "open_file", format: "gp5" },
    ]);
  });

  it("counts the event without a format the core would refuse", () => {
    const calls = mockTauri();
    track("export", "alphatex");
    track("open_file", "my song.gp5");
    expect(tracked(calls)).toEqual([
      { event: "export", format: null },
      { event: "open_file", format: null },
    ]);
  });

  it("only sends fixed details belonging to the event", () => {
    const calls = mockTauri();
    track("pedal_add", "amp_sim");
    track("plugin_add", "VST3");
    track("copy_to_instrument", "bass-4");
    track("record_to_tab", "drums");
    track("sound_library_import", "cab");
    track("pedal_add", "vst3");
    track("plugin_add", "/Library/Audio/Plugins/private.vst3");
    track("audio_input_change", "My audio interface");
    expect(tracked(calls)).toEqual([
      { event: "pedal_add", format: "amp_sim" },
      { event: "plugin_add", format: "vst3" },
      { event: "copy_to_instrument", format: "bass-4" },
      { event: "record_to_tab", format: "drums" },
      { event: "sound_library_import", format: "cab" },
      { event: "pedal_add", format: null },
      { event: "plugin_add", format: null },
      { event: "audio_input_change", format: null },
    ]);
  });

  it("sends the sound set, the instrument and the tour only from the fixed lists (#153)", () => {
    const calls = mockTauri();
    track("soundfont_select", "Musescore-General");
    track("play_soundfont", "custom");
    track("soundfont_download", "arachno");
    track("record_to_tab_start", "bass");
    track("record_to_tab_file", "drums");
    track("tour_finish", "speed-trainer");
    track("soundfont_select", "My Bank.sf2");
    track("play_soundfont", "stored:my-bank");
    track("soundfont_download", "custom");
    track("record_to_tab_start", "violin");
    track("tour_start", "my tour");
    track("drum_normalize", "pdf");
    expect(tracked(calls)).toEqual([
      { event: "soundfont_select", format: "musescore-general" },
      { event: "play_soundfont", format: "custom" },
      { event: "soundfont_download", format: "arachno" },
      { event: "record_to_tab_start", format: "bass" },
      { event: "record_to_tab_file", format: "drums" },
      { event: "tour_finish", format: "speed-trainer" },
      { event: "soundfont_select", format: null },
      { event: "play_soundfont", format: null },
      { event: "soundfont_download", format: null },
      { event: "record_to_tab_start", format: null },
      { event: "tour_start", format: null },
      { event: "drum_normalize", format: null },
    ]);
  });

  it("counts an audio lane turned into sheet music by instrument, and the audio lanes tour (#235)", () => {
    const calls = mockTauri();
    track("lane_transcribe", "Guitar");
    track("lane_transcribe", "drums");
    track("lane_transcribe", "violin");
    track("lane_transcribe", "/Users/me/Music/vocals.wav");
    track("lane_transcribe");
    track("tour_start", "audio-lanes");
    track("tour_finish", "audio-lanes");
    track("tour_close", "audio lanes");
    expect(tracked(calls)).toEqual([
      { event: "lane_transcribe", format: "guitar" },
      { event: "lane_transcribe", format: "drums" },
      { event: "lane_transcribe", format: null },
      { event: "lane_transcribe", format: null },
      { event: "lane_transcribe", format: null },
      { event: "tour_start", format: "audio-lanes" },
      { event: "tour_finish", format: "audio-lanes" },
      { event: "tour_close", format: null },
    ]);
  });

  it("counts Practice together only with the fixed words (#158)", () => {
    const calls = mockTauri();
    track("practice_together_open", "Toolbar");
    track("practice_together_host", "lan");
    track("practice_together_join", "internet");
    track("practice_together_sync", "good");
    track("practice_together_end", "peer_left");
    track("practice_together_length", "5_15m");
    track("practice_together_play");
    track("practice_together_host", "ABCD-EFGH");
    track("practice_together_join", "192.168.1.20");
    track("practice_together_tab", "My Song.gp");
    track("practice_together_play", "Johnny");
    expect(tracked(calls)).toEqual([
      { event: "practice_together_open", format: "toolbar" },
      { event: "practice_together_host", format: "lan" },
      { event: "practice_together_join", format: "internet" },
      { event: "practice_together_sync", format: "good" },
      { event: "practice_together_end", format: "peer_left" },
      { event: "practice_together_length", format: "5_15m" },
      { event: "practice_together_play", format: null },
      { event: "practice_together_host", format: null },
      { event: "practice_together_join", format: null },
      { event: "practice_together_tab", format: null },
      { event: "practice_together_play", format: null },
    ]);
  });

  it("counts Edit together only with the fixed words (#281)", () => {
    const calls = mockTauri();
    track("edit_together_open", "menu");
    track("edit_together_host", "internet");
    track("edit_together_join", "lan");
    track("edit_together_play");
    track("edit_together_host", "ABCD-EFGH");
    track("edit_together_play", "Johnny");
    expect(tracked(calls)).toEqual([
      { event: "edit_together_open", format: "menu" },
      { event: "edit_together_host", format: "internet" },
      { event: "edit_together_join", format: "lan" },
      { event: "edit_together_play", format: null },
      { event: "edit_together_host", format: null },
      { event: "edit_together_play", format: null },
    ]);
  });

  it("counts the AI engine with the install size and the state of the rights confirmation (#150)", () => {
    const calls = mockTauri();
    track("ai_install", "Medium");
    track("ai_rights_confirmed");
    track("ai_transcribe_start", "rights_confirmed");
    track("ai_transcribe_file", "rights_unconfirmed");
    track("ai_install", "huge");
    track("ai_transcribe_start", "yes please");
    track("ai_rights_confirmed", "true");
    expect(tracked(calls)).toEqual([
      { event: "ai_install", format: "medium" },
      { event: "ai_rights_confirmed", format: null },
      { event: "ai_transcribe_start", format: "rights_confirmed" },
      { event: "ai_transcribe_file", format: "rights_unconfirmed" },
      { event: "ai_install", format: null },
      { event: "ai_transcribe_start", format: null },
      { event: "ai_rights_confirmed", format: null },
    ]);
  });

  it("takes the fixed details of the error and panic counters only", () => {
    const calls = mockTauri();
    track("error", "audio:io");
    track("error", "CLOUD:Network");
    track("panic", "stems");
    track("error", "audio");
    track("error", "/Users/jane/My Song.gp5");
    track("panic", "audio:io");
    track("panic", "thread 'main' panicked at src/audio/engine.rs:1");
    expect(tracked(calls)).toEqual([
      { event: "error", format: "audio:io" },
      { event: "error", format: "cloud:network" },
      { event: "panic", format: "stems" },
      { event: "error", format: null },
      { event: "error", format: null },
      { event: "panic", format: null },
      { event: "panic", format: null },
    ]);
  });

  it("names a sound set by its fixed id, and an imported file only as custom", () => {
    expect(soundFontCounterId({ id: "sonivox" })).toBe("sonivox");
    expect(soundFontCounterId({ id: "fluidr3" })).toBe("fluidr3");
    expect(soundFontCounterId({ id: "stored:arachno", stored: true, catalogue: "arachno" })).toBe(
      "arachno",
    );
    expect(soundFontCounterId({ id: "stored:my-bank", stored: true, catalogue: null })).toBe(
      "custom",
    );
    expect(soundFontCounterId({ id: "stored:my-bank", stored: true })).toBe("custom");
  });

  it("never throws or rejects when the core fails", async () => {
    mockTauri({
      track_event: () => {
        throw { kind: "io", message: "disk on fire" };
      },
    });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    track("play");
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe("usage settings", () => {
  it("are absent in a browser", async () => {
    expect(await getUsageSettings()).toBeNull();
  });

  it("are read from and written to the core", async () => {
    const calls = mockTauri();
    expect(await getUsageSettings()).toEqual({ enabled: true, available: false, noticeSeen: true });
    expect(await setUsageSettings({ enabled: false })).toMatchObject({ enabled: false });
    expect(calls.find((c) => c.cmd === "set_usage_settings")?.args).toEqual({
      enabled: false,
      noticeSeen: null,
    });
    expect(await setUsageSettings({ noticeSeen: false })).toEqual({
      enabled: false,
      available: false,
      noticeSeen: false,
    });
  });
});
