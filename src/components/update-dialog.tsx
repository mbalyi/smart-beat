import {
  CircleAlertIcon,
  CircleCheckIcon,
  DownloadIcon,
  LoaderCircleIcon,
  RotateCcwIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import hero from "@/assets/update/hero.webp";
import logo from "@/assets/update/logo.webp";
import { DIALOG_NEON, DialogArt, DialogLogo } from "@/components/ai/dialog-art";
import { ReleaseNotes } from "@/components/release-notes";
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
import type { Updater, UpdaterState } from "@/hooks/use-updater";
import { describeProgress, type DownloadProgress, type UpdateInfo } from "@/lib/updater";
import { cn } from "@/lib/utils";

/** One size for every state, so the window never jumps between checking, notes and progress. */
const UPDATE_FRAME = cn(DIALOG_NEON, "h-[min(40rem,calc(100dvh-2rem))]");

/** The rocket beside the text on wide screens; the text keeps clear of it. */
const HERO = { src: hero, place: "top-[26%] right-6 w-[22%]" };
const CLEAR_OF_HERO = "md:pr-[27%]";

function titleOf(state: UpdaterState): string {
  switch (state.status) {
    case "checking":
      return "Checking for updates";
    case "up-to-date":
      return "You're up to date";
    case "available":
      return "Update available";
    case "downloading":
      return "Downloading the update";
    case "installing":
      return "Installing the update";
    case "error":
      return "Couldn't update Smart Beat";
    case "idle":
      return "Updates";
  }
}

function descriptionOf(state: UpdaterState): string {
  switch (state.status) {
    case "checking":
      return "Looking for a newer version of Smart Beat.";
    case "up-to-date":
      return state.version
        ? `Smart Beat ${state.version} is the latest version.`
        : "You have the latest version of Smart Beat.";
    case "available":
      return "A newer version of Smart Beat is ready to download. Nothing is installed until you say so.";
    case "downloading":
    case "installing":
      return "Smart Beat restarts when the update is installed.";
    case "error":
      return "The update didn't go through. Your songs and settings are untouched.";
    case "idle":
      return "";
  }
}

/** A card on the dialog's art, readable in light and dark. */
function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("rounded-xl border bg-card/90 px-4 py-3 dark:bg-card/85", className)}>
      {children}
    </div>
  );
}

function Versions({ info }: { info: UpdateInfo }) {
  return (
    <Card>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Installed version</dt>
        <dd className="font-semibold tabular-nums">{info.currentVersion}</dd>
        <dt className="text-muted-foreground">Available version</dt>
        <dd className="font-semibold text-primary tabular-nums">{info.version}</dd>
      </dl>
    </Card>
  );
}

function Notes({ notes }: { notes: string }) {
  return (
    <Card className="flex flex-col gap-2">
      <section aria-labelledby="release-notes-title" className="flex flex-col gap-2">
        <h3 id="release-notes-title" className="text-base font-semibold">
          Release notes
        </h3>
        {notes.trim() ? (
          <ReleaseNotes markdown={notes} />
        ) : (
          <p className="text-sm text-muted-foreground">
            No release notes were published for this version.
          </p>
        )}
      </section>
    </Card>
  );
}

function DownloadBar({ progress }: { progress: DownloadProgress }) {
  const { downloaded, total } = progress;
  return (
    <Card className="flex flex-col gap-2">
      <progress
        aria-label="Download progress"
        // No value while the size is unknown: the browser shows an indeterminate bar.
        value={total ? Math.min(downloaded, total) : undefined}
        max={total ?? undefined}
        className="h-2.5 w-full overflow-hidden rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
      />
      <p className="text-sm text-muted-foreground tabular-nums">{describeProgress(progress)}</p>
    </Card>
  );
}

/** A one-line state with an icon: checking, installing, up to date. */
function StatusLine({
  icon,
  role,
  children,
}: {
  icon: ReactNode;
  role?: "status";
  children: ReactNode;
}) {
  return (
    <Card className="flex items-center gap-3 text-sm font-medium">
      {icon}
      <p role={role}>{children}</p>
    </Card>
  );
}

const SPINNER = (
  <LoaderCircleIcon aria-hidden="true" className="size-5 shrink-0 animate-spin text-primary" />
);

function BodyOf({ state }: { state: UpdaterState }) {
  switch (state.status) {
    case "checking":
      return (
        <StatusLine icon={SPINNER} role="status">
          Checking…
        </StatusLine>
      );
    case "up-to-date":
      return (
        <StatusLine
          icon={<CircleCheckIcon aria-hidden="true" className="size-5 shrink-0 text-primary" />}
        >
          Smart Beat looks for a new version once a day, and you can check again from Help › Check
          for Updates.
        </StatusLine>
      );
    case "available":
      return (
        <>
          <Versions info={state.info} />
          <Notes notes={state.info.notes} />
        </>
      );
    case "downloading":
      return (
        <>
          <Versions info={state.info} />
          <DownloadBar progress={state.progress} />
        </>
      );
    case "installing":
      return (
        <>
          <Versions info={state.info} />
          <StatusLine icon={SPINNER} role="status">
            Installing version {state.info.version}…
          </StatusLine>
        </>
      );
    case "error":
      return (
        <Card className="flex items-start gap-3 border-destructive/50 text-sm">
          <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-destructive" />
          <p role="alert" className="min-w-0 break-words">
            {state.message}
          </p>
        </Card>
      );
    case "idle":
      return null;
  }
}

function FooterOf({
  state,
  install,
  dismiss,
  checkNow,
}: Pick<Updater, "state" | "install" | "dismiss" | "checkNow">) {
  switch (state.status) {
    case "downloading":
    case "installing":
      // Nothing to click: closing mid-download would leave the update half done.
      return (
        <p className="text-sm text-muted-foreground">
          Keep Smart Beat open. It restarts by itself when the update is in place.
        </p>
      );
    case "available":
      return (
        <>
          <Button variant="outline" size="lg" className="min-w-28 bg-card" onClick={dismiss}>
            Later
          </Button>
          <Button size="lg" className="min-w-52" onClick={install}>
            <DownloadIcon aria-hidden="true" data-icon="inline-start" />
            Download &amp; Install
          </Button>
        </>
      );
    default:
      return (
        <>
          <Button variant="outline" size="lg" className="min-w-28 bg-card" onClick={dismiss}>
            Close
          </Button>
          {state.status === "error" && (
            <Button size="lg" className="min-w-52" onClick={checkNow}>
              <RotateCcwIcon aria-hidden="true" data-icon="inline-start" />
              Try again
            </Button>
          )}
        </>
      );
  }
}

/** Help › Check for Updates… and the prompt an automatic check shows when it finds an update. */
export function UpdateDialog({ updater }: { updater: Updater }) {
  const { state, open, install, dismiss, checkNow } = updater;
  const busy = state.status === "downloading" || state.status === "installing";
  // The title picture reads "Update available": only shown while there is one.
  const hasUpdate = busy || state.status === "available";
  const notesShown = state.status === "available";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
    >
      <DialogContent
        size="xl"
        className={UPDATE_FRAME}
        showCloseButton={!busy}
        // Closing mid-download would leave the update half done.
        onEscapeKeyDown={(event) => busy && event.preventDefault()}
        onInteractOutside={(event) => busy && event.preventDefault()}
      >
        <div className="relative isolate flex min-h-0 flex-1 flex-col">
          <DialogArt hero={HERO} name="update" />
          <DialogHeader className="gap-3 px-6 pt-3 md:px-9">
            {hasUpdate && <DialogLogo src={logo} testId="update-logo" />}
            <DialogTitle
              className={cn(
                state.status === "available" ? "sr-only" : "text-2xl font-bold",
                !hasUpdate && "pt-3",
              )}
            >
              {titleOf(state)}
            </DialogTitle>
            <DialogDescription className={cn("text-base", CLEAR_OF_HERO)}>
              {descriptionOf(state)}
            </DialogDescription>
          </DialogHeader>
          <DialogBody
            className={cn(
              "gap-3 px-6 pb-4 md:px-9",
              notesShown && "outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            )}
            // Long notes scroll here: focusable, so the keyboard can scroll them too.
            {...(notesShown && {
              tabIndex: 0,
              role: "region",
              "aria-label": "Update details",
            })}
          >
            <div className={cn("flex flex-col gap-3", CLEAR_OF_HERO)}>
              <BodyOf state={state} />
            </div>
          </DialogBody>
          <DialogFooter className="mt-0 min-h-[4.25rem] flex-row flex-wrap items-center justify-between gap-2 border-t-0 bg-transparent px-6 pt-2 pb-5 sm:justify-between md:px-9">
            <FooterOf state={state} install={install} dismiss={dismiss} checkNow={checkNow} />
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
