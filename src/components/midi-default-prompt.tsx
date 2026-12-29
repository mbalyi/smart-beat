import { CircleAlertIcon, FileMusicIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useState } from "react";

import hero from "@/assets/features/open-play-and-practice.png";
import wordmark from "@/assets/smart-beat-wordmark.png";
import { DIALOG_NEON, DialogArt, DialogLogo } from "@/components/ai/dialog-art";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { errorText } from "@/lib/errors";
import {
  midiDefaultPromptAnswered,
  offersMidiDefault,
  rememberMidiDefaultAnswer,
  startupIsQuiet,
  type MidiDefaultAnswer,
} from "@/lib/midi-default-prompt";
import { getMidiDefaultApp, isTauri, makeMidiDefaultApp, type MidiDefaultApp } from "@/lib/tauri";
import { cn } from "@/lib/utils";

/** How long the start must be quiet (no splash, no other window) before the question shows. */
export const MIDI_PROMPT_SETTLE_MS = 1200;
/** How often the start is looked at while the question waits. */
const POLL_MS = 250;

const FRAME = cn(DIALOG_NEON, "h-[min(32rem,calc(100dvh-2rem))]");
/** The amp beside the text on wide screens; the text keeps clear of it. */
const HERO = { src: hero, place: "top-[16%] right-5 w-[30%]" };
const CLEAR_OF_HERO = "md:pr-[33%]";

const FAILED = "Smart Beat could not be made the default app for MIDI files.";

/**
 * Asks once whether MIDI files (.mid, .midi) should open in Smart Beat (#288). It waits until
 * the start is quiet (the splash gone, What's new, the update dialog and the tour closed) and
 * never changes the default without the user pressing Make default.
 */
export function MidiDefaultPrompt({
  blocked,
  settleMs = MIDI_PROMPT_SETTLE_MS,
}: {
  /** Another start-up window may still open (the tour is deciding, an update check is due…). */
  blocked: boolean;
  settleMs?: number;
}) {
  const [state, setState] = useState<MidiDefaultApp | null>(null);
  const [open, setOpen] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri() || midiDefaultPromptAnswered()) return;
    let live = true;
    getMidiDefaultApp()
      .then((found) => {
        if (live && offersMidiDefault(found)) setState(found);
      })
      .catch((e: unknown) => console.warn("Could not read the default app for MIDI files", e));
    return () => {
      live = false;
    };
  }, []);

  const waiting = state !== null && !open && !answered;
  useEffect(() => {
    if (!waiting || blocked) return;
    let live = true;
    let quietSince: number | null = null;
    // Read again once per wait: the interval may tick again before the dialog's render lands.
    let checked = false;
    // The state was read at the start: while the question waited, the user may have made Smart
    // Beat the default in Settings (or answered in another window), so read both again first.
    const openIfStillWanted = async () => {
      checked = true;
      try {
        const now = midiDefaultPromptAnswered() ? null : await getMidiDefaultApp();
        if (!live) return;
        if (offersMidiDefault(now)) {
          setState(now);
          setOpen(true);
        } else setAnswered(true);
      } catch (e) {
        console.warn("Could not read the default app for MIDI files", e);
        if (live) setAnswered(true);
      }
    };
    const look = () => {
      if (checked) return;
      if (!startupIsQuiet()) {
        quietSince = null;
        return;
      }
      quietSince ??= Date.now();
      if (Date.now() - quietSince >= settleMs) void openIfStillWanted();
    };
    look();
    const timer = window.setInterval(look, Math.min(POLL_MS, Math.max(settleMs, 1)));
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [waiting, blocked, settleMs]);

  const answer = (value: MidiDefaultAnswer) => {
    rememberMidiDefaultAnswer(value);
    setAnswered(true);
  };
  const close = () => {
    if (busy) return;
    if (!answered) answer("not-now");
    setOpen(false);
  };
  const makeDefault = async () => {
    answer("make-default");
    setBusy(true);
    setError(null);
    try {
      const next = await makeMidiDefaultApp();
      if (next.isDefault === true || next.opensSettings) setOpen(false);
      else setError(`${FAILED} Try again later in Settings › Open MIDI files with Smart Beat.`);
    } catch (e) {
      setError(`${FAILED} ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  if (!state) return null;
  const windows = state.opensSettings;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        size="xl"
        data-testid="midi-default-prompt"
        className={FRAME}
        showCloseButton={!busy}
        onEscapeKeyDown={(event) => busy && event.preventDefault()}
        onInteractOutside={(event) => busy && event.preventDefault()}
      >
        <div className="relative isolate flex min-h-0 flex-1 flex-col">
          <DialogArt hero={HERO} name="midi-default" />
          <DialogHeader className="gap-3 px-6 pt-3 md:px-9">
            <DialogLogo
              src={wordmark}
              testId="midi-default-logo"
              className="mt-0 ml-0 h-[64px] md:h-[72px]"
            />
            <DialogTitle className={cn("text-2xl font-bold", CLEAR_OF_HERO)}>
              Open MIDI files with Smart Beat?
            </DialogTitle>
            <DialogDescription className={cn("text-base", CLEAR_OF_HERO)}>
              Double-click a .mid or .midi file and it opens in Smart Beat, ready to play, practise
              and edit, the same as your Guitar Pro files.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className={cn("gap-3 px-6 pb-4 md:px-9", CLEAR_OF_HERO)}>
            <div className="flex items-start gap-3 rounded-xl border bg-card/90 px-4 py-3 text-sm dark:bg-card/85">
              <FileMusicIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              {windows ? (
                <p>
                  Windows asks you to choose Smart Beat yourself. Make default opens Settings ›
                  Default apps: pick Smart Beat for .mid and .midi files there.
                </p>
              ) : (
                <p>
                  Smart Beat becomes the app that opens MIDI files. You can pick another app later
                  in your system settings, and Settings › Open MIDI files with Smart Beat shows
                  which one it is.
                </p>
              )}
            </div>
            {error && (
              <div className="flex items-start gap-3 rounded-xl border border-destructive/50 bg-card/90 px-4 py-3 text-sm dark:bg-card/85">
                <CircleAlertIcon
                  aria-hidden="true"
                  className="mt-0.5 size-5 shrink-0 text-destructive"
                />
                <p role="alert" className="min-w-0 break-words">
                  {error}
                </p>
              </div>
            )}
          </DialogBody>
          <DialogFooter className="mt-0 flex-row justify-between border-t-0 bg-transparent px-6 pt-2 pb-5 md:px-9">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="min-w-28 bg-card"
              disabled={busy}
              onClick={close}
            >
              Not now
            </Button>
            <Button
              type="button"
              size="lg"
              className="min-w-52"
              disabled={busy}
              onClick={() => void makeDefault()}
            >
              {busy && (
                <LoaderCircleIcon
                  aria-hidden="true"
                  data-icon="inline-start"
                  className="animate-spin"
                />
              )}
              {error ? "Try again" : "Make default"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
