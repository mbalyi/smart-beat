import {
  ArrowRightIcon,
  BugIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  EyeIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LightbulbIcon,
  MessageCircleIcon,
  PaperclipIcon,
  SendIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import logo from "@/assets/report-bug/logo.webp";
import splashLeft from "@/assets/whats-new/splash-bottom-left.webp";
import splashRight from "@/assets/whats-new/splash-bottom-right.webp";
import { DIALOG_NEON, DialogLogo, DialogStepper } from "@/components/ai/dialog-art";
import type { AppDialogProps } from "@/components/app-dialogs";
import { ExternalLink } from "@/components/external-link";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorText } from "@/lib/errors";
import {
  collectDiagnostics,
  draftProblem,
  EMPTY_DRAFT,
  hasText,
  issueBody,
  LIMITS,
  REPORT_KINDS,
  toReport,
  type DiagnosticItem,
  type DiagnosticKey,
  type ReportDraft,
  type ReportPrefill,
} from "@/lib/feedback";
import { CONTACT_MAILTO, PROJECT } from "@/lib/project-info";
import { openBugReportPage, submitBugReport, type ReportKind, type Submitted } from "@/lib/tauri";
import { cn } from "@/lib/utils";

const STEPS = ["Describe", "Review", "Sent"] as const;

/** What the title says to a screen reader on each step; sighted users see the title picture. */
const TITLES = ["Report a bug", "Report a bug, step 2 of 3: review", "Thank you"] as const;

const KIND_ICONS: Record<ReportKind, LucideIcon> = {
  bug: BugIcon,
  idea: LightbulbIcon,
  other: MessageCircleIcon,
};

/** Typed text and placeholders stay smaller than the field's name, at every width. */
const FIELD_TEXT = "text-[13px] md:text-[13px]";

const CARD = "rounded-xl border bg-card p-3 sm:p-4";

/** The graffiti around the dialog: behind everything, never in the way, hidden from readers. */
function ReportArt() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      <img
        src={splashLeft}
        alt=""
        className="absolute bottom-0 left-0 w-[38%] opacity-20 dark:opacity-40"
      />
      <img
        src={splashRight}
        alt=""
        className="absolute right-0 bottom-0 w-[26%] opacity-20 dark:opacity-40"
      />
    </div>
  );
}

/** A hairline that sets the header and the footer apart from what scrolls between them. */
function Rule() {
  return (
    <div
      aria-hidden="true"
      className="mx-6 h-px shrink-0 bg-linear-to-r from-primary/60 via-border to-transparent md:mx-9"
    />
  );
}

function Field({
  label,
  minimum,
  hint,
  problemId,
  children,
}: {
  label: string;
  /** How much a required field needs, shown beside its name. */
  minimum?: string;
  hint?: string;
  /** The message about what is wrong with this field, when something is. */
  problemId?: string;
  children: (control: {
    id: string;
    className: string;
    "aria-required": boolean | undefined;
    "aria-invalid": boolean | undefined;
    "aria-describedby": string | undefined;
  }) => React.ReactNode;
}) {
  const id = useId();
  const minimumId = minimum ? `${id}-minimum` : undefined;
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <label htmlFor={id} className="text-sm font-semibold">
          {label}
        </label>
        {minimum && (
          <p id={minimumId} className="text-xs text-muted-foreground">
            {minimum}
          </p>
        )}
      </div>
      {children({
        id,
        className: FIELD_TEXT,
        "aria-required": minimum ? true : undefined,
        "aria-invalid": problemId ? true : undefined,
        "aria-describedby": [minimumId, hintId, problemId].filter(Boolean).join(" ") || undefined,
      })}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Everything a visit holds. Mounted only while the dialog is open. */
function ReportFlow({
  prefill,
  onDirtyChange,
  onSendingChange,
  onClose,
}: {
  prefill: ReportPrefill;
  /** Whether closing now would lose something the user typed. */
  onDirtyChange: (dirty: boolean) => void;
  /** While a report is on its way the dialog stays: it can no longer be taken back. */
  onSendingChange: (sending: boolean) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState(0);
  const [start] = useState<ReportDraft>(() => ({ ...EMPTY_DRAFT, ...prefill }));
  const [draft, setDraft] = useState(start);
  const [items, setItems] = useState<DiagnosticItem[] | null>(null);
  const [removed, setRemoved] = useState<ReadonlySet<DiagnosticKey>>(new Set());
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<Submitted | null>(null);
  const [error, setError] = useState<string | null>(null);

  // What an error message filled in was not typed, so it is not lost by closing.
  const typed = (["title", "description", "steps", "contact"] as const).some(
    (key) => draft[key] !== start[key],
  );
  const dirty = typed && hasText(draft) && outcome?.status !== "sent";
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => onSendingChange(sending), [sending, onSendingChange]);

  // A new step takes the keyboard to its title, not to whichever button is now under it.
  const title = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    title.current?.focus();
  }, [step]);

  // A failure may be far below what is in view: taking the focus there also scrolls to it.
  const failed = outcome !== null && outcome.status !== "sent";
  const failure = useRef<HTMLDivElement>(null);
  useEffect(() => failure.current?.focus(), [outcome, error]);

  useEffect(() => {
    let current = true;
    void collectDiagnostics().then((found) => {
      if (current) setItems(found);
    });
    return () => {
      current = false;
    };
  }, []);

  const problem = draftProblem(draft);
  // Said only once something was typed, and pinned to the field it is about (the order of
  // `draftProblem`). A field nothing was typed into yet is not called wrong.
  const shownProblem = step === 0 && hasText(draft) ? problem : null;
  const length = (text: string) => [...text.trim()].length;
  const wrongField =
    length(draft.title) < LIMITS.minTitle
      ? "title"
      : length(draft.description) < LIMITS.minDescription
        ? "description"
        : "contact";
  const problemIn = shownProblem && draft[wrongField] !== "" ? wrongField : null;
  const problemId = useId();
  const filedId = useId();
  const report = toReport(draft, items ?? [], removed);
  const body = issueBody(report, items ?? []);
  const set = (change: Partial<ReportDraft>) => setDraft((now) => ({ ...now, ...change }));

  const send = async () => {
    setSending(true);
    setError(null);
    // So that the same failure a second time is a new one: announced and focused again.
    setOutcome(null);
    try {
      const result = await submitBugReport(report);
      setOutcome(result);
      if (result.status === "sent") setStep(2);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };

  const openInBrowser = async () => {
    setError(null);
    try {
      await openBugReportPage(report.kind, report.title, body);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col">
      <ReportArt />
      <DialogHeader className="gap-3 px-6 pt-3 md:px-9 [@media(max-height:32rem)]:gap-0 [@media(max-height:32rem)]:pt-2">
        <DialogTitle
          ref={title}
          tabIndex={-1}
          aria-describedby={step === 2 ? filedId : undefined}
          className="flex outline-none"
        >
          {/* The smallest window (480x360) needs the height for the form. */}
          <DialogLogo
            src={logo}
            testId="report-bug-logo"
            className="-mt-1 -ml-2 h-[72px] max-w-full sm:-ml-3 sm:h-[94px] [@media(max-height:32rem)]:-mt-1 [@media(max-height:32rem)]:-ml-2 [@media(max-height:32rem)]:h-11"
          />
          <span className="sr-only">{TITLES[step]}</span>
        </DialogTitle>
        <div className="[@media(max-height:32rem)]:hidden">
          <DialogStepper labels={STEPS} current={step} />
        </div>
        <DialogDescription className="[@media(max-height:32rem)]:sr-only">
          {step === 0 && (
            <>
              Tell us what went wrong or what you would like. No account is needed.
              <span className="sr-only"> Your report is public: anyone can read it on GitHub.</span>
            </>
          )}
          {step === 1 &&
            "Check what will be sent. Nothing leaves your computer before you press Send."}
          {step === 2 && "Your report is now a public issue that the developers will read."}
        </DialogDescription>
      </DialogHeader>
      <Rule />

      <DialogBody
        key={step}
        className="gap-3 px-6 py-3 md:px-9 [@media(max-height:32rem)]:gap-2 [@media(max-height:32rem)]:py-2"
      >
        {step === 0 && (
          <>
            <div className="flex shrink-0 gap-3 rounded-xl border border-primary/30 bg-[color-mix(in_oklab,var(--primary)_7%,var(--card))] p-3 text-[13px] leading-relaxed [@media(max-height:32rem)]:py-2 [@media(max-height:32rem)]:leading-snug">
              <GlobeIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong>Your report is public:</strong> anyone can read it on GitHub. Leave out
                private details. For a security problem, do not report it here:{" "}
                <ExternalLink href={CONTACT_MAILTO} className="underline underline-offset-2">
                  write to {PROJECT.email}
                </ExternalLink>
                .
              </p>
            </div>
            <ToggleGroup
              type="single"
              aria-label="Kind of report"
              value={draft.kind}
              onValueChange={(value) => value && set({ kind: value as ReportKind })}
              className="w-full shrink-0 gap-2"
            >
              {REPORT_KINDS.map(({ value, label }) => {
                const Icon = KIND_ICONS[value];
                return (
                  <ToggleGroupItem
                    key={value}
                    value={value}
                    className="h-9 flex-1 gap-2 rounded-lg border border-border bg-card text-sm font-semibold data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                  >
                    <Icon aria-hidden="true" />
                    {label}
                  </ToggleGroupItem>
                );
              })}
            </ToggleGroup>
            <div className={cn(CARD, "flex shrink-0 flex-col gap-4")}>
              <Field
                label="Title"
                minimum={`At least ${LIMITS.minTitle} characters`}
                problemId={problemIn === "title" ? problemId : undefined}
              >
                {(control) => (
                  <Input
                    {...control}
                    value={draft.title}
                    maxLength={LIMITS.maxTitle}
                    placeholder="Short summary"
                    onChange={(event) => set({ title: event.target.value })}
                  />
                )}
              </Field>
              <Field
                label="What happened"
                minimum={`At least ${LIMITS.minDescription} characters`}
                problemId={problemIn === "description" ? problemId : undefined}
              >
                {(control) => (
                  <Textarea
                    {...control}
                    value={draft.description}
                    maxLength={LIMITS.maxText}
                    rows={4}
                    placeholder="What did you do, what did you expect, what happened instead?"
                    onChange={(event) => set({ description: event.target.value })}
                  />
                )}
              </Field>
              <Field label="Steps to reproduce (optional)">
                {(control) => (
                  <Textarea
                    {...control}
                    value={draft.steps}
                    maxLength={LIMITS.maxText}
                    rows={3}
                    onChange={(event) => set({ steps: event.target.value })}
                  />
                )}
              </Field>
              <Field
                label="E-mail (optional)"
                hint="Only if you want an answer by e-mail. It is public, like the rest of the report."
                problemId={problemIn === "contact" ? problemId : undefined}
              >
                {(control) => (
                  <Input
                    {...control}
                    type="email"
                    value={draft.contact}
                    maxLength={LIMITS.maxContact}
                    onChange={(event) => set({ contact: event.target.value })}
                  />
                )}
              </Field>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <fieldset className={cn(CARD, "flex shrink-0 flex-col gap-2")}>
              <legend className="sr-only">Details to attach</legend>
              <p aria-hidden="true" className="flex items-center gap-2 font-semibold">
                <PaperclipIcon className="size-4 text-primary" />
                Details to attach
              </p>
              {items === null && <p role="status">Collecting details…</p>}
              {items?.length === 0 && <p>There are no details to attach.</p>}
              {items?.map((item) => (
                <label key={item.key} className="flex items-start gap-2">
                  <Checkbox
                    checked={!removed.has(item.key)}
                    onCheckedChange={(checked) =>
                      setRemoved((now) => {
                        const next = new Set(now);
                        if (checked === true) next.delete(item.key);
                        else next.add(item.key);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{item.label}:</span>{" "}
                    <span className="text-muted-foreground">{[item.value].flat().join(", ")}</span>
                  </span>
                </label>
              ))}
              <p className="text-xs text-muted-foreground">
                No songs, file names or folders are attached.
              </p>
            </fieldset>
            <section aria-label="Preview of the issue" className={cn(CARD, "shrink-0")}>
              <p className="flex items-center gap-2 font-semibold">
                <EyeIcon aria-hidden="true" className="size-4 text-primary" />
                Preview
              </p>
              <div
                // Scrolls on its own, so the keyboard has to reach it.
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
                tabIndex={0}
                role="group"
                aria-label="Issue text"
                className="mt-2 max-h-48 overflow-y-auto rounded-lg border bg-popover p-3"
              >
                <p className="font-bold break-words">{report.title}</p>
                <pre className="mt-2 font-sans text-[13px] break-words whitespace-pre-wrap">
                  {body}
                </pre>
              </div>
            </section>
          </>
        )}

        {step === 2 && outcome?.status === "sent" && (
          <div
            className={cn(CARD, "my-auto flex shrink-0 flex-col items-center gap-3 text-center")}
          >
            <CircleCheckIcon aria-hidden="true" className="size-10 text-primary" />
            {/* The dialog's title already says it to screen readers. */}
            <p aria-hidden="true" className="text-2xl font-bold">
              Thank you
            </p>
            <p id={filedId} role="status">
              Filed as issue number {outcome.number}.{" "}
              <ExternalLink href={outcome.url} className="font-semibold underline">
                View the issue
              </ExternalLink>
            </p>
          </div>
        )}

        {((step === 1 && failed) || error) && (
          <div ref={failure} tabIndex={-1} className="flex shrink-0 flex-col gap-2 outline-none">
            {step === 1 && failed && (
              <div role="alert" className={cn(CARD, "flex flex-col gap-2")}>
                <p>
                  {outcome.status === "rate-limited"
                    ? "Too many reports were sent from the app. Try again later, or open this one in your browser instead"
                    : "The report could not be sent from the app. You can open it in your browser instead"}{" "}
                  (a GitHub account is needed).
                </p>
                <Button
                  variant="outline"
                  className="self-start"
                  onClick={() => void openInBrowser()}
                >
                  <ExternalLinkIcon aria-hidden="true" />
                  Open in browser
                </Button>
              </div>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        )}
      </DialogBody>
      <p role="status" data-testid="report-bug-sending" className="sr-only">
        {sending ? "Sending your report…" : ""}
      </p>
      <Rule />
      {step === 0 && (
        // Outside the scrolling part, so it is in view. Always there, so that a screen reader
        // notices when the text in it changes.
        <p
          id={problemId}
          role="status"
          data-testid="report-bug-problem"
          className={
            shownProblem
              ? "mx-6 mt-2 flex w-fit shrink-0 items-center gap-2 rounded-lg bg-popover text-[13px] text-muted-foreground md:mx-9"
              : "sr-only"
          }
        >
          {shownProblem && (
            <>
              <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-destructive" />
              {shownProblem}
            </>
          )}
        </p>
      )}

      <DialogFooter className="mt-0 flex-row justify-between border-t-0 bg-transparent px-6 pt-3 pb-5 sm:justify-between md:px-9 [@media(max-height:32rem)]:pt-2 [@media(max-height:32rem)]:pb-3">
        <Button
          variant="outline"
          size="lg"
          className={cn("min-w-28 bg-card dark:bg-card", step === 2 && "invisible")}
          disabled={sending}
          onClick={() => {
            if (step === 0) return onClose();
            setOutcome(null);
            setError(null);
            setStep(0);
          }}
        >
          {step === 0 ? "Close" : "Back"}
        </Button>
        {step === 0 && (
          <Button
            size="lg"
            className="min-w-40 sm:min-w-52"
            disabled={!!problem}
            onClick={() => setStep(1)}
          >
            Review
            <ArrowRightIcon aria-hidden="true" />
          </Button>
        )}
        {step === 1 && (
          <Button
            size="lg"
            // Not `disabled` while sending: that would drop the keyboard focus.
            className={cn(
              "min-w-40 sm:min-w-52",
              sending && "cursor-not-allowed opacity-50 hover:bg-primary",
            )}
            disabled={items === null}
            aria-disabled={sending || undefined}
            onClick={() => {
              if (!sending) void send();
            }}
          >
            <SendIcon aria-hidden="true" />
            {sending ? "Sending…" : "Send"}
          </Button>
        )}
        {step === 2 && (
          <Button size="lg" className="min-w-40 sm:min-w-52" onClick={onClose}>
            Done
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}

/** Report a bug or send feedback: it becomes a public GitHub issue (#267). */
export function ReportBugDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  prefill = {},
}: AppDialogProps & { prefill?: ReportPrefill }) {
  const [dirty, setDirty] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Where the keyboard was when the question came up. The question has no trigger, so Radix
  // would otherwise leave the focus on the page body after "Keep writing".
  const askedFrom = useRef<HTMLElement | null>(null);

  const close = () => {
    askedFrom.current = null;
    setConfirming(false);
    setDirty(false);
    setSending(false);
    onOpenChange(false);
  };
  const requestClose = () => {
    if (sending) return;
    if (!dirty) return close();
    askedFrom.current = document.activeElement as HTMLElement | null;
    setConfirming(true);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : requestClose())}>
        <DialogContent
          onCloseAutoFocus={onCloseAutoFocus}
          // A click outside must not throw away what was typed.
          onPointerDownOutside={(event) => dirty && event.preventDefault()}
          size="xl"
          className={cn(DIALOG_NEON, "h-[min(46rem,calc(100dvh-2rem))] sm:max-w-2xl")}
        >
          {open && (
            <ReportFlow
              prefill={prefill}
              onDirtyChange={setDirty}
              onSendingChange={setSending}
              onClose={requestClose}
            />
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            if (!askedFrom.current?.isConnected) return;
            event.preventDefault();
            askedFrom.current.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your report?</AlertDialogTitle>
            <AlertDialogDescription>
              It has not been sent. What you typed will be lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {/* Radix focuses the Cancel button: without it the keyboard stays in the form. */}
            <AlertDialogCancel>Keep writing</AlertDialogCancel>
            <Button variant="destructive" onClick={close}>
              Discard
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
