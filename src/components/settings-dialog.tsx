import {
  CloudIcon,
  FileMusicIcon,
  KeyboardMusicIcon,
  MicIcon,
  ShieldCheckIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";

import settingsTitle from "@/assets/settings/settings-title.webp";
import type { AppDialogProps } from "@/components/app-dialogs";
import { AsyncContent } from "@/components/async-content";
import { DIALOG_NEON, DialogArt, DialogLogo } from "@/components/ai/dialog-art";
import { CloudAccounts } from "@/components/cloud-accounts";
import { AudioInputSetting } from "@/components/audio-input-setting";
import { MidiSettings } from "@/components/midi/midi-settings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { usePromise } from "@/hooks/use-promise";
import { announceCloudChange } from "@/lib/cloud-changes";
import { setCrashReports } from "@/lib/crash-reports";
import { errorText } from "@/lib/errors";
import {
  detectCloudFolders,
  getAppInfo,
  getCloudFolder,
  getCrashReportSettings,
  getMidiDefaultApp,
  isTauri,
  makeMidiDefaultApp,
  pickCloudFolder,
  setCloudFolder,
  type CloudFolderCandidate,
  type CrashReportSettings,
  type MidiDefaultApp,
} from "@/lib/tauri";
import { getUsageSettings, setUsageSettings, type UsageSettings } from "@/lib/telemetry";

function UsageSetting({ initial }: { initial: UsageSettings | null }) {
  const switchId = useId();
  const descriptionId = useId();
  const [enabled, setEnabled] = useState(initial?.enabled ?? false);
  const [error, setError] = useState<string | null>(null);

  if (!initial?.available) {
    return (
      <p className="text-sm text-muted-foreground">
        This version of Smart Beat does not collect any usage statistics.
      </p>
    );
  }

  const change = async (next: boolean) => {
    setEnabled(next);
    setError(null);
    try {
      await setUsageSettings({ enabled: next });
    } catch (e) {
      setEnabled(!next);
      setError(`The setting could not be saved. ${errorText(e)}`);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-4">
        <label htmlFor={switchId} className="font-medium">
          Share anonymous usage counts
        </label>
        <Switch
          id={switchId}
          checked={enabled}
          onCheckedChange={(next) => void change(next)}
          aria-describedby={descriptionId}
        />
      </div>
      <p id={descriptionId} className="text-sm text-muted-foreground">
        Smart Beat counts how often features such as Loop, Metronome, Count-in or Export are used,
        per day, with the app version, your operating system and the installer type. There is no
        identifier, so the counts cannot be tied to you or your computer. When something fails or
        the app crashes, it counts that too, only as a fixed category such as audio or cloud, never
        the error message. Songs, file names, sound names and anything you type are never sent.
        Switching this off also deletes counts that have not been sent yet.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function CrashReportSetting({ initial }: { initial: CrashReportSettings | null }) {
  const switchId = useId();
  const descriptionId = useId();
  const [enabled, setEnabled] = useState(initial?.enabled ?? false);
  const [error, setError] = useState<string | null>(null);
  // A save in flight: the switch waits for it, so two overlapping saves cannot race.
  const [saving, setSaving] = useState(false);

  if (!initial?.available) {
    return (
      <p className="text-sm text-muted-foreground">
        This version of Smart Beat does not send crash reports.
      </p>
    );
  }

  const change = async (next: boolean) => {
    if (saving) return;
    setSaving(true);
    setEnabled(next);
    setError(null);
    try {
      setEnabled((await setCrashReports(next)).enabled);
    } catch (e) {
      setEnabled(!next);
      setError(`The setting could not be saved. ${errorText(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-4">
        <label htmlFor={switchId} className="font-medium">
          Send crash reports
        </label>
        <Switch
          id={switchId}
          checked={enabled}
          disabled={saving}
          onCheckedChange={(next) => void change(next)}
          aria-describedby={descriptionId}
        />
      </div>
      <p id={descriptionId} className="text-sm text-muted-foreground">
        On by default; switch it off whenever you like. When Smart Beat fails, it sends a report so
        the problem can be fixed: the kind of error, the names and line numbers of Smart Beat&apos;s
        own code where it happened, the app version and your operating system (macOS, Windows or
        Linux). When an action fails, it also sends the action&apos;s name and the error text, with
        names, file names and folders removed first. Your songs, your name and anything you type
        stay on your computer. Smart Beat never records your screen, never makes screenshots and
        never records sessions. Switching this off stops sending at once, and reports that have not
        been sent are discarded.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export type SettingsSection = "audio" | "midi" | "cloud" | "files" | "privacy";

/** The frame of the dialog: the neon ring and a height that never jumps between sections. */
const SETTINGS_FRAME = `${DIALOG_NEON} h-[min(46rem,calc(100dvh-2rem))] sm:max-w-3xl`;

export function SettingsDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  section = null,
}: AppDialogProps & {
  /** The section to scroll to and focus when the dialog opens (Help › Cloud Storage Settings…). */
  section?: SettingsSection | null;
}) {
  const sections = useRef<Partial<Record<SettingsSection, HTMLElement | null>>>({});
  const desktop = isTauri();
  const register = (id: SettingsSection, node: HTMLElement | null) => {
    sections.current[id] = node;
  };

  const focusSection = (event: Event) => {
    const target = section ? sections.current[section] : null;
    if (!target) return;
    event.preventDefault();
    target.scrollIntoView?.({ block: "start" });
    target.focus({ preventScroll: true });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={focusSection}
        size="xl"
        className={SETTINGS_FRAME}
      >
        <div className="relative isolate flex min-h-0 flex-1 flex-col">
          <DialogArt name="settings" />
          <DialogHeader className="gap-3 px-6 pt-3 md:px-9">
            <DialogLogo src={settingsTitle} testId="settings-title-art" />
            <DialogTitle className="sr-only">Settings</DialogTitle>
            <DialogDescription className="text-base">
              Choose your audio input and MIDI devices, connect your cloud storage, open MIDI files
              with Smart Beat and decide what you share.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="gap-3 px-6 pb-4 md:px-9">
            {open && (
              <>
                <SettingsCard
                  id="audio"
                  title="Audio input"
                  icon={MicIcon}
                  register={register}
                  testId="settings-audio"
                >
                  <AudioInputSetting />
                </SettingsCard>
                {desktop && (
                  <SettingsCard
                    id="midi"
                    title="MIDI devices"
                    icon={KeyboardMusicIcon}
                    register={register}
                    testId="settings-midi"
                  >
                    <MidiSettings />
                  </SettingsCard>
                )}
                {desktop && (
                  <SettingsCard
                    id="cloud"
                    title="Cloud storage"
                    icon={CloudIcon}
                    register={register}
                    testId="settings-cloud"
                  >
                    <LoadedCloudFolder />
                    <div className="border-t pt-4">
                      <CloudAccounts />
                    </div>
                  </SettingsCard>
                )}
                {desktop && (
                  <SettingsCard
                    id="files"
                    title="Files"
                    icon={FileMusicIcon}
                    register={register}
                    testId="settings-files"
                  >
                    <LoadedMidiDefault />
                  </SettingsCard>
                )}
                <SettingsCard
                  id="privacy"
                  title="Privacy and usage statistics"
                  icon={ShieldCheckIcon}
                  register={register}
                  testId="settings-privacy"
                >
                  <LoadedSettings />
                  <div className="border-t pt-4">
                    <LoadedCrashReports />
                  </div>
                </SettingsCard>
              </>
            )}
          </DialogBody>
          <DialogFooter className="mt-0 flex-row justify-end border-t-0 bg-transparent px-6 pt-2 pb-5 md:px-9">
            <DialogClose asChild>
              <Button type="button" variant="outline" size="lg" className="min-w-28 bg-card">
                Close
              </Button>
            </DialogClose>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One group of settings as a card. The card can take focus so a menu item can point at it. */
function SettingsCard({
  id,
  title,
  icon: Icon,
  register,
  testId,
  children,
}: {
  id: SettingsSection;
  title: string;
  icon: LucideIcon;
  register: (id: SettingsSection, node: HTMLElement | null) => void;
  testId: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      ref={(node) => register(id, node)}
      tabIndex={-1}
      aria-labelledby={headingId}
      data-testid={testId}
      className="flex shrink-0 flex-col gap-4 rounded-xl border bg-card/90 p-4 outline-none focus-visible:ring-2 focus-visible:ring-primary/70 dark:bg-card/85"
    >
      <h3 id={headingId} className="flex items-center gap-2 text-base font-semibold">
        <Icon aria-hidden="true" className="size-5 shrink-0 text-primary" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function LoadedSettings() {
  const state = usePromise(getUsageSettings);
  return (
    <AsyncContent
      state={state}
      loadingLabel="Loading settings…"
      errorMessage={(error) => `Settings are unavailable. ${errorText(error)}`}
    >
      {(settings) => <UsageSetting initial={settings} />}
    </AsyncContent>
  );
}

function LoadedCrashReports() {
  const state = usePromise(getCrashReportSettings);
  return (
    <AsyncContent
      state={state}
      loadingLabel="Loading crash report settings…"
      errorMessage={(error) => `Crash report settings are unavailable. ${errorText(error)}`}
    >
      {(settings) => <CrashReportSetting initial={settings} />}
    </AsyncContent>
  );
}

/** How to give MIDI files to another app: Smart Beat cannot undo the system default itself. */
function otherAppHint(os: string | null): string {
  switch (os) {
    case "macos":
      return "select a MIDI file in Finder, choose File › Get Info, pick the app under Open with and click Change All";
    case "windows":
      return "pick it in Windows Settings › Apps › Default apps";
    default:
      return "pick it in your desktop's default apps settings";
  }
}

const MIDI_FAILED = "Smart Beat could not be made the default app for MIDI files.";

async function loadMidiDefault() {
  const [state, os] = await Promise.all([
    getMidiDefaultApp(),
    getAppInfo()
      .then((info) => info.os)
      .catch(() => null),
  ]);
  return { state, os };
}

function LoadedMidiDefault() {
  const state = usePromise(loadMidiDefault);
  return (
    <AsyncContent
      state={state}
      loadingLabel="Loading the app for MIDI files…"
      errorMessage={(error) =>
        `The app that opens MIDI files could not be read. ${errorText(error)}`
      }
    >
      {({ state: initial, os }) => <MidiDefaultSetting initial={initial} os={os} />}
    </AsyncContent>
  );
}

/**
 * Settings › Open MIDI files with Smart Beat (#288): the state the system reports, read back
 * after every change. Smart Beat can only make itself the default; it cannot undo that.
 */
function MidiDefaultSetting({
  initial,
  os,
}: {
  initial: MidiDefaultApp | null;
  os: string | null;
}) {
  const switchId = useId();
  const descriptionId = useId();
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Windows opened Settings › Default apps: the user picks Smart Beat there. */
  const [sentToSettings, setSentToSettings] = useState(false);

  const recheck = async () => {
    setError(null);
    try {
      setState(await getMidiDefaultApp());
    } catch (e) {
      setError(`The app that opens MIDI files could not be read. ${errorText(e)}`);
    }
  };

  // Back from Windows Settings: read the choice again.
  const waitingForSettings = sentToSettings && state?.isDefault !== true;
  const readAgain = useEffectEvent(() => void recheck());
  useEffect(() => {
    if (!waitingForSettings) return;
    const onFocus = () => readAgain();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [waitingForSettings]);

  if (!state?.supported) {
    return (
      <p className="text-sm text-muted-foreground">
        This version of Smart Beat cannot choose the app that opens MIDI files (for example a
        development build).
      </p>
    );
  }

  const make = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await makeMidiDefaultApp();
      setState(next);
      if (next.opensSettings) setSentToSettings(true);
      else if (next.isDefault !== true) {
        setError(`${MIDI_FAILED} The system kept the app it had.`);
      }
    } catch (e) {
      setError(`${MIDI_FAILED} ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const on = state.isDefault === true;
  // Only Windows sends the user to Settings; elsewhere an unknown state still offers the switch,
  // which sets the default and reads it back.
  const unknown = state.isDefault === null && state.opensSettings;
  const description = on
    ? `Double-clicking a .mid or .midi file opens it in Smart Beat. Smart Beat cannot switch this off itself: to open MIDI files with another app, ${otherAppHint(os)}.`
    : state.opensSettings
      ? "Double-click a .mid or .midi file to open it in Smart Beat. Windows asks you to choose Smart Beat yourself: this opens Settings › Default apps, where you pick Smart Beat for .mid and .midi files."
      : "Double-click a .mid or .midi file to open it in Smart Beat, the same as your Guitar Pro files.";

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-4">
        {unknown ? (
          <span className="font-medium">Open MIDI files with Smart Beat</span>
        ) : (
          <>
            <label htmlFor={switchId} className="font-medium">
              Open MIDI files with Smart Beat
            </label>
            <Switch
              id={switchId}
              checked={on}
              disabled={busy || on}
              onCheckedChange={(next) => next && void make()}
              aria-describedby={descriptionId}
            />
          </>
        )}
      </div>
      <p id={descriptionId} className="text-sm text-muted-foreground">
        {unknown
          ? "Windows does not say which app opens MIDI files. Open Settings › Default apps and pick Smart Beat for .mid and .midi files there."
          : description}
      </p>
      {unknown && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void make()}
          >
            Open Default apps settings
          </Button>
        </div>
      )}
      {waitingForSettings && (
        <div className="flex flex-col items-start gap-2">
          <p role="status" className="text-sm">
            {unknown
              ? "Windows Settings is open. Pick Smart Beat for .mid and .midi files there."
              : "Windows Settings is open, and MIDI files still open in another app. Pick Smart Beat for .mid and .midi files there, then check again."}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void recheck()}>
            Check again
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

async function loadCloudFolder() {
  const [folder, candidates] = await Promise.all([getCloudFolder(), detectCloudFolders()]);
  return { folder, candidates };
}

function LoadedCloudFolder() {
  const state = usePromise(loadCloudFolder);
  return (
    <AsyncContent
      state={state}
      loadingLabel="Loading cloud folder…"
      errorMessage={(error) => `The cloud folder is unavailable. ${errorText(error)}`}
    >
      {({ folder, candidates }) => <CloudFolderSetting initial={folder} candidates={candidates} />}
    </AsyncContent>
  );
}

function CloudFolderSetting({
  initial,
  candidates,
}: {
  initial: string | null;
  candidates: CloudFolderCandidate[];
}) {
  const [folder, setFolder] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  // Folder paths stay on this computer: nothing here is reported to usage statistics.
  const link = async (next: string | null) => {
    setError(null);
    try {
      setFolder(await setCloudFolder(next));
      announceCloudChange();
    } catch (e) {
      setError(`The cloud folder could not be saved. ${errorText(e)}`);
    }
  };

  const choose = async () => {
    setError(null);
    try {
      const picked = await pickCloudFolder();
      if (picked) await link(picked);
    } catch (e) {
      setError(`The folder could not be chosen. ${errorText(e)}`);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Link a folder that your cloud service already syncs (iCloud Drive, Dropbox, OneDrive, Google
        Drive) to keep your songs on all your computers. Saved stems can be kept there too: Smart
        Beat only writes the files, and your drive app uploads them.
      </p>
      <p className="text-sm" data-testid="cloud-folder-current">
        {folder ? (
          <>
            <span className="font-medium">Linked folder: </span>
            <span className="break-all">{folder}</span>
          </>
        ) : (
          "No folder linked."
        )}
      </p>
      {candidates.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {candidates.map((candidate) => (
            <Button
              key={candidate.path}
              type="button"
              variant="outline"
              size="sm"
              title={candidate.path}
              onClick={() => void link(candidate.path)}
            >
              Use {candidate.provider}
            </Button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => void choose()}>
          Choose folder
        </Button>
        {folder && (
          <Button type="button" variant="outline" size="sm" onClick={() => void link(null)}>
            Unlink
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
