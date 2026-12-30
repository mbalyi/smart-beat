/** A report as the app sends it. */
export const report = (extra: Record<string, unknown> = {}) => ({
  kind: "bug",
  title: "No sound after unplugging",
  description: "Playback stays silent until a restart.",
  steps: "",
  diagnostics: {
    version: "1.4.0",
    os: "macos",
    arch: "aarch64",
    tauri: "2.9.0",
    installer: "dmg",
    audioEngine: "native",
    errors: ["audio:audio (audio_start)"],
    sentryEventId: "0123456789abcdef0123456789abcdef",
  },
  ...extra,
});
