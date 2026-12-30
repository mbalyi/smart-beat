import { act, screen, waitFor, within } from "@testing-library/react";

import { SettingsDialog } from "@/components/settings-dialog";
import {
  readAudioInput,
  readAudioInputChannel,
  storeAudioInput,
  storeAudioInputChannel,
} from "@/lib/audio/input";
import { onCloudChange } from "@/lib/cloud-changes";
import { expectNoA11yViolations } from "@/test/axe";
import { installMediaDevices } from "@/test/media-devices";
import { renderWithProviders } from "@/test/render";
import { backend, mockTauri } from "@/test/tauri";

const BUILT_IN = { deviceId: "built-in", label: "MacBook Pro Microphone" };
const SCARLETT = { deviceId: "scarlett", label: "Scarlett 2i2 USB" };

function renderSettings() {
  const onOpenChange = vi.fn();
  return {
    ...renderWithProviders(<SettingsDialog open onOpenChange={onOpenChange} />),
    onOpenChange,
  };
}

describe("SettingsDialog", () => {
  it("offers the usage counters switch in a build that can send them", async () => {
    mockTauri();
    backend.usage = { enabled: true, available: true, noticeSeen: true };
    renderSettings();

    const toggle = await screen.findByRole("switch", { name: "Share anonymous usage counts" });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/no identifier/);
    // Failures and crashes are counted too, and the text says only a fixed category (#164).
    expect(toggle).toHaveAccessibleDescription(
      /fixed category such as audio or cloud, never the error message/,
    );
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    // One accessible name: the wordmark is decorative, the title text is sr-only.
    expect(screen.getAllByRole("heading", { name: "Settings" })).toHaveLength(1);
    expect(screen.queryByRole("img", { name: /settings/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("settings-title-art")).toHaveAttribute("alt", "");
    expect(
      screen.getByText(
        "Choose your audio input and MIDI devices, connect your cloud storage, open MIDI files with Smart Beat and decide what you share.",
      ),
    ).toBeInTheDocument();
    await expectNoA11yViolations();
  });

  it("switches the counters off and on, saving each change", async () => {
    const calls = mockTauri();
    backend.usage = { enabled: true, available: true, noticeSeen: true };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", { name: "Share anonymous usage counts" });
    await user.click(toggle);
    await waitFor(() => expect(backend.usage.enabled).toBe(false));
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(backend.usage.enabled).toBe(true));
    expect(calls.filter((c) => c.cmd === "set_usage_settings")).toHaveLength(2);
  });

  it("puts the switch back and says so when the setting can't be saved", async () => {
    mockTauri({
      set_usage_settings: () => {
        throw { kind: "io", message: "disk on fire" };
      },
    });
    backend.usage = { enabled: true, available: true, noticeSeen: true };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", { name: "Share anonymous usage counts" });
    await user.click(toggle);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The setting could not be saved. disk on fire",
    );
    expect(toggle).toBeChecked();
  });

  it("offers the crash reports switch, on by default, when the build can send them", async () => {
    mockTauri();
    backend.crashReports = { enabled: true, available: true };
    renderSettings();

    const toggle = await screen.findByRole("switch", { name: "Send crash reports" });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/On by default; switch it off whenever you like/);
    expect(toggle).toHaveAccessibleDescription(/never records your screen/);
    expect(toggle).toHaveAccessibleDescription(/never makes screenshots/);
    expect(toggle).toHaveAccessibleDescription(/never records sessions/);
    expect(toggle).toHaveAccessibleDescription(/names, file names and folders removed first/);
    expect(toggle).toHaveAccessibleDescription(/stops sending at once/);
    // Independent from the usage counters, which have no switch in this build.
    expect(
      within(screen.getByRole("region", { name: "Privacy and usage statistics" })).getAllByRole(
        "switch",
      ),
    ).toHaveLength(1);
    await expectNoA11yViolations();
  });

  it("switches crash reports on and off, saving each change and the usage setting apart", async () => {
    const calls = mockTauri();
    backend.crashReports = { enabled: false, available: true };
    backend.usage = { enabled: true, available: true, noticeSeen: true };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", { name: "Send crash reports" });
    await user.click(toggle);
    await waitFor(() => expect(backend.crashReports.enabled).toBe(true));
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(backend.crashReports.enabled).toBe(false));
    expect(toggle).not.toBeChecked();

    const saved = calls.filter((c) => c.cmd === "set_crash_report_settings");
    expect(saved.map((c) => c.args)).toEqual([{ enabled: true }, { enabled: false }]);
    expect(backend.usage.enabled).toBe(true);
    expect(calls.some((c) => c.cmd === "set_usage_settings")).toBe(false);
  });

  it("puts the crash reports switch back and says so when it can't be saved", async () => {
    mockTauri({
      set_crash_report_settings: () => {
        throw { kind: "io", message: "disk on fire" };
      },
    });
    backend.crashReports = { enabled: false, available: true };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", { name: "Send crash reports" });
    await user.click(toggle);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The setting could not be saved. disk on fire",
    );
    expect(toggle).not.toBeChecked();
  });

  it("holds the crash reports switch while a save is in flight, so two saves cannot race", async () => {
    let finish: () => void = () => {};
    const calls = mockTauri({
      set_crash_report_settings: (args) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ enabled: (args as { enabled: boolean }).enabled, available: true });
        }),
    });
    backend.crashReports = { enabled: false, available: true };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", { name: "Send crash reports" });
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeDisabled());
    // A second click while the first save is pending is ignored.
    await user.click(toggle);
    expect(calls.filter((c) => c.cmd === "set_crash_report_settings")).toHaveLength(1);

    act(() => finish());
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
  });

  it("says so when this version cannot send crash reports", async () => {
    mockTauri();
    renderSettings();
    expect(await screen.findByText(/does not send crash reports/)).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Send crash reports" })).not.toBeInTheDocument();
  });

  it("explains unavailable crash report settings", async () => {
    mockTauri({
      get_crash_report_settings: () => {
        throw { kind: "io", message: "no access" };
      },
    });
    renderSettings();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Crash report settings are unavailable/,
    );
  });

  it("says so when this version collects nothing", async () => {
    mockTauri();
    renderSettings();

    expect(await screen.findByText(/does not collect any usage statistics/)).toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: "Share anonymous usage counts" }),
    ).not.toBeInTheDocument();
  });

  it("explains an unavailable settings store", async () => {
    mockTauri({
      get_usage_settings: () => {
        throw { kind: "io", message: "no access" };
      },
    });
    renderSettings();
    expect(await screen.findByRole("alert")).toHaveTextContent(/Settings are unavailable/);
  });

  it("is unavailable in a browser", async () => {
    renderSettings();
    expect(await screen.findByText(/does not collect any usage statistics/)).toBeInTheDocument();
    expect(await screen.findByText("Audio inputs are not available here.")).toBeInTheDocument();
  });

  it("closes with Escape", async () => {
    mockTauri();
    const { user, onOpenChange } = renderSettings();
    await screen.findByText(/does not collect/);
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});

describe("SettingsDialog: audio input", () => {
  const input = () => screen.findByRole("combobox", { name: "Input" });
  const options = async (user: ReturnType<typeof renderSettings>["user"]) => {
    await user.click(await input());
    const names = (await screen.findAllByRole("option")).map((o) => o.textContent);
    await user.keyboard("{Escape}");
    return names;
  };

  it("lists the inputs and remembers the one chosen for the whole app", async () => {
    installMediaDevices({ inputs: [BUILT_IN, SCARLETT] });
    const { user } = renderSettings();

    expect(await input()).toHaveTextContent("System default");
    expect(await input()).toHaveAccessibleDescription(
      /What the tuner and the monitor track listen to/,
    );
    expect(screen.getByRole("region", { name: "Audio input" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show all inputs" })).not.toBeInTheDocument();
    // The channel is for the monitor track, which needs the desktop app.
    expect(screen.queryByRole("combobox", { name: "Channel" })).not.toBeInTheDocument();
    await expectNoA11yViolations();

    await user.click(await input());
    await user.click(await screen.findByRole("option", { name: "Scarlett 2i2 USB" }));
    expect(readAudioInput()).toEqual(SCARLETT);
    expect(await input()).toHaveTextContent("Scarlett 2i2 USB");

    await user.click(await input());
    await user.click(await screen.findByRole("option", { name: "System default" }));
    expect(readAudioInput()).toBeNull();
  });

  it("shows all inputs once Smart Beat may use the microphone, and lets go of it", async () => {
    const devices = installMediaDevices({ inputs: [BUILT_IN, SCARLETT], hidden: true });
    const { user } = renderSettings();

    expect(await options(user)).toEqual(["System default"]);
    await expectNoA11yViolations();
    await user.click(screen.getByRole("button", { name: "Show all inputs" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Show all inputs" })).not.toBeInTheDocument(),
    );
    expect(devices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(devices.stop).toHaveBeenCalledTimes(1);
    expect(await options(user)).toEqual(["System default", BUILT_IN.label, SCARLETT.label]);
  });

  it("explains how to allow the microphone when showing all inputs is blocked", async () => {
    installMediaDevices({ inputs: [BUILT_IN], hidden: true, denied: true });
    const { user } = renderSettings();

    await user.click(await screen.findByRole("button", { name: "Show all inputs" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Privacy & Security › Microphone/);
  });

  it("keeps a chosen input that is unplugged, and finds it again when it is plugged in", async () => {
    storeAudioInput(SCARLETT);
    const devices = installMediaDevices({ inputs: [BUILT_IN] });
    const { user } = renderSettings();

    expect(await input()).toHaveTextContent("Scarlett 2i2 USB (not connected)");
    act(() => devices.setInputs([BUILT_IN, SCARLETT]));
    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveTextContent(/^Scarlett 2i2 USB$/),
    );
    expect(await options(user)).toEqual(["System default", BUILT_IN.label, SCARLETT.label]);
  });

  it("shows the chosen input by name while the names are hidden", async () => {
    storeAudioInput(SCARLETT);
    installMediaDevices({ inputs: [BUILT_IN, SCARLETT], hidden: true });
    renderSettings();
    expect(await input()).toHaveTextContent(/^Scarlett 2i2 USB$/);
  });

  it("knows an input again by its name when its id changed", async () => {
    storeAudioInput({ deviceId: "old-id", label: SCARLETT.label });
    installMediaDevices({ inputs: [BUILT_IN, SCARLETT] });
    const { user } = renderSettings();
    expect(await input()).toHaveTextContent(/^Scarlett 2i2 USB$/);
    expect(await options(user)).toEqual(["System default", BUILT_IN.label, SCARLETT.label]);
  });
});

describe("SettingsDialog: input channel (the monitor track's)", () => {
  it("has no channel choice in the browser even for a multi-input interface", async () => {
    installMediaDevices({ inputs: [SCARLETT] });
    storeAudioInput(SCARLETT);
    renderSettings();
    await screen.findByRole("combobox", { name: "Input" });
    expect(screen.queryByRole("combobox", { name: "Channel" })).not.toBeInTheDocument();
  });
  const channel = () => screen.findByRole("combobox", { name: "Channel" });

  it("chooses the channel of a multi-input interface, in the desktop app", async () => {
    const calls = mockTauri({ audio_input_channels: () => 2 });
    storeAudioInput(SCARLETT);
    installMediaDevices({ inputs: [BUILT_IN, SCARLETT] });
    const { user } = renderSettings();

    expect(await channel()).toHaveTextContent("Input 1");
    expect(await channel()).toHaveAccessibleDescription(/What the monitor track plays/);
    expect(calls.find((c) => c.cmd === "audio_input_channels")?.args).toEqual({
      device: "Scarlett 2i2 USB",
    });
    await expectNoA11yViolations();

    await user.click(await channel());
    await user.click(await screen.findByRole("option", { name: "Input 2" }));
    expect(readAudioInputChannel()).toBe(1);
    await user.click(await channel());
    await user.click(await screen.findByRole("option", { name: "All inputs mixed" }));
    expect(readAudioInputChannel()).toBeNull();
  });

  it("starts another input on its first channel", async () => {
    mockTauri({ audio_input_channels: () => 2 });
    storeAudioInput(SCARLETT);
    storeAudioInputChannel(1);
    installMediaDevices({ inputs: [BUILT_IN, SCARLETT] });
    const { user } = renderSettings();

    await user.click(await screen.findByRole("combobox", { name: "Input" }));
    await user.click(await screen.findByRole("option", { name: BUILT_IN.label }));
    expect(readAudioInputChannel()).toBe(0);
  });

  it("has no channel choice for an input with one channel", async () => {
    const calls = mockTauri({ audio_input_channels: () => 1 });
    installMediaDevices({ inputs: [BUILT_IN] });
    renderSettings();
    await screen.findByRole("combobox", { name: "Input" });
    await waitFor(() => expect(calls.some((c) => c.cmd === "audio_input_channels")).toBe(true));
    expect(screen.queryByRole("combobox", { name: "Channel" })).not.toBeInTheDocument();
  });
});

describe("SettingsDialog: layout", () => {
  it("describes all three sections in its subtitle and lists them as cards", async () => {
    mockTauri({ get_cloud_folder: () => null, detect_cloud_folders: () => [] });
    renderSettings();

    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(dialog).toHaveAccessibleDescription(/audio input.*cloud storage.*share/i);
    for (const name of ["Audio input", "Cloud storage", "Privacy and usage statistics"]) {
      expect(await screen.findByRole("region", { name })).toBeInTheDocument();
    }
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(2);
    await expectNoA11yViolations();
  });

  it("focuses the cloud storage section when opened on it", async () => {
    mockTauri({ get_cloud_folder: () => null, detect_cloud_folders: () => [] });
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} section="cloud" />);

    const cloud = await screen.findByRole("region", { name: "Cloud storage" });
    await waitFor(() => expect(cloud).toHaveFocus());
  });

  it("starts on the first control when no section is asked for", async () => {
    mockTauri({ get_cloud_folder: () => null, detect_cloud_folders: () => [] });
    renderSettings();
    const cloud = await screen.findByRole("region", { name: "Cloud storage" });
    expect(cloud).not.toHaveFocus();
  });
});

describe("SettingsDialog: cloud folder", () => {
  it("is not offered in the browser", async () => {
    installMediaDevices({ inputs: [BUILT_IN] });
    renderSettings();
    await screen.findByRole("combobox", { name: "Input" });
    expect(screen.queryByText("Cloud folder")).not.toBeInTheDocument();
  });

  it("links a detected provider, a chosen folder, and unlinks again", async () => {
    let folder: string | null = null;
    const calls = mockTauri({
      get_cloud_folder: () => folder,
      set_cloud_folder: (args) => (folder = (args as { folder: string | null }).folder),
      detect_cloud_folders: () => [
        { provider: "Dropbox", path: "/Users/me/Dropbox" },
        { provider: "iCloud Drive", path: "/Users/me/iCloud" },
      ],
    });
    backend.dialogResult = "/Users/me/Songs";
    const { user } = renderSettings();

    expect(await screen.findByText("No folder linked.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unlink" })).not.toBeInTheDocument();
    await expectNoA11yViolations();

    await user.click(screen.getByRole("button", { name: "Use Dropbox" }));
    expect(await screen.findByText("/Users/me/Dropbox")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Choose folder" }));
    expect(await screen.findByText("/Users/me/Songs")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Unlink" }));
    expect(await screen.findByText("No folder linked.")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "set_cloud_folder").map((c) => c.args)).toEqual([
      { folder: "/Users/me/Dropbox" },
      { folder: "/Users/me/Songs" },
      { folder: null },
    ]);
  });

  it("tells the start screen when the folder is linked or unlinked", async () => {
    let folder: string | null = null;
    mockTauri({
      get_cloud_folder: () => folder,
      set_cloud_folder: (args) => (folder = (args as { folder: string | null }).folder),
      detect_cloud_folders: () => [{ provider: "Dropbox", path: "/Users/me/Dropbox" }],
    });
    const changed = vi.fn();
    const stop = onCloudChange(changed);
    const { user } = renderSettings();

    await user.click(await screen.findByRole("button", { name: "Use Dropbox" }));
    await screen.findByText("/Users/me/Dropbox");
    expect(changed).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Unlink" }));
    await screen.findByText("No folder linked.");
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
  });

  it("keeps the folder and says so when linking fails, and sends no path to usage stats", async () => {
    const calls = mockTauri({
      get_cloud_folder: () => "/Users/me/Dropbox",
      detect_cloud_folders: () => [],
      set_cloud_folder: () => {
        throw { kind: "io", message: "disk on fire" };
      },
    });
    const { user } = renderSettings();

    await user.click(await screen.findByRole("button", { name: "Unlink" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be saved/);
    expect(screen.getByText("/Users/me/Dropbox")).toBeInTheDocument();
    expect(
      calls.some((c) => /usage|telemetry/i.test(c.cmd) && c.cmd !== "get_usage_settings"),
    ).toBe(false);
  });
});

describe("SettingsDialog: Open MIDI files with Smart Beat (#288)", () => {
  const SWITCH = { name: "Open MIDI files with Smart Beat" };

  it("shows that Smart Beat opens MIDI files, and how to pick another app", async () => {
    mockTauri();
    renderSettings();

    const files = await screen.findByRole("region", { name: "Files" });
    const toggle = await within(files).findByRole("switch", SWITCH);
    expect(toggle).toBeChecked();
    // Smart Beat cannot undo the system default itself.
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription(/Get Info.*Open with.*Change All/);
    await expectNoA11yViolations();
  });

  it("turns on: makes Smart Beat the default and shows the state read back", async () => {
    const calls = mockTauri();
    backend.midiDefault = { supported: true, isDefault: false, opensSettings: false };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", SWITCH);
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
    await user.click(toggle);

    await waitFor(() => expect(toggle).toBeChecked());
    expect(toggle).toBeDisabled();
    expect(calls.filter((c) => c.cmd === "make_midi_default_app")).toHaveLength(1);
  });

  it("stays off after Windows opened Default apps, and checks again", async () => {
    const calls = mockTauri();
    backend.midiDefault = { supported: true, isDefault: false, opensSettings: true };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", SWITCH);
    expect(toggle).toHaveAccessibleDescription(/Windows asks you to choose Smart Beat yourself/);
    await user.click(toggle);

    expect(await screen.findByText(/MIDI files still open in another app/)).toHaveAttribute(
      "role",
      "status",
    );
    expect(toggle).not.toBeChecked();

    // The user picked Smart Beat in Windows Settings.
    backend.midiDefault = { ...backend.midiDefault, isDefault: true };
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(toggle).toBeChecked());
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "midi_default_app")).toHaveLength(2);
  });

  it("reads the choice again when the window comes back into focus", async () => {
    mockTauri();
    backend.midiDefault = { supported: true, isDefault: false, opensSettings: true };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", SWITCH);
    await user.click(toggle);
    await screen.findByRole("button", { name: "Check again" });

    backend.midiDefault = { ...backend.midiDefault, isDefault: true };
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(toggle).toBeChecked());
  });

  it("offers a button to Default apps when Windows does not say which app it is", async () => {
    const calls = mockTauri();
    backend.midiDefault = { supported: true, isDefault: null, opensSettings: true };
    const { user } = renderSettings();

    const button = await screen.findByRole("button", { name: "Open Default apps settings" });
    expect(screen.queryByRole("switch", SWITCH)).not.toBeInTheDocument();
    await user.click(button);
    await waitFor(() =>
      expect(calls.filter((c) => c.cmd === "make_midi_default_app")).toHaveLength(1),
    );
    expect(await screen.findByRole("button", { name: "Check again" })).toBeInTheDocument();
  });

  it("keeps the switch, not the Windows button, when Linux cannot read the default", async () => {
    const calls = mockTauri();
    backend.midiDefault = { supported: true, isDefault: null, opensSettings: false };
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", SWITCH);
    expect(
      screen.queryByRole("button", { name: "Open Default apps settings" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Windows/)).not.toBeInTheDocument();
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(calls.filter((c) => c.cmd === "make_midi_default_app")).toHaveLength(1);
  });

  it("says so when this version cannot set it", async () => {
    mockTauri();
    backend.midiDefault = { supported: false, isDefault: false, opensSettings: false };
    renderSettings();

    expect(
      await screen.findByText(/cannot choose the app that opens MIDI files/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch", SWITCH)).not.toBeInTheDocument();
  });

  it("says why it could not be made the default, and stays off", async () => {
    mockTauri();
    backend.midiDefault = { supported: true, isDefault: false, opensSettings: false };
    backend.midiDefaultError = "Launch Services said no";
    const { user } = renderSettings();

    const toggle = await screen.findByRole("switch", SWITCH);
    await user.click(toggle);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Smart Beat could not be made the default app for MIDI files. Launch Services said no",
    );
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
  });

  it("explains a state that cannot be read", async () => {
    mockTauri({
      midi_default_app: () => {
        throw { kind: "io", message: "no access" };
      },
    });
    renderSettings();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /The app that opens MIDI files could not be read\. no access/,
    );
  });

  it("is not offered in the browser", async () => {
    renderSettings();
    await screen.findByText(/does not collect any usage statistics/);
    expect(screen.queryByRole("region", { name: "Files" })).not.toBeInTheDocument();
  });
});
