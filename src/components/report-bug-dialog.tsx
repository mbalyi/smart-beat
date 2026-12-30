import { ArrowRightIcon, ExternalLinkIcon, SendIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import splashLeft from "@/assets/whats-new/splash-bottom-left.webp";
import splashRight from "@/assets/whats-new/splash-bottom-right.webp";
import { DIALOG_NEON, DialogStepper } from "@/components/ai/dialog-art";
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

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string, describedBy: string | undefined) => React.ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      {children(id, hintId)}
      {hint && (
        <p id={hintId} className="w-fit rounded bg-popover text-xs text-muted-foreground">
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
  const report = toReport(draft, items ?? [], removed);
  const body = issueBody(report, items ?? []);
  const set = (change: Partial<ReportDraft>) => setDraft((now) => ({ ...now, ...change }));

  const send = async () => {
    setSending(true);
    setError(null);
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
      <DialogHeader className="px-6 pt-4 md:px-9">
        {/* The smallest window (480x360) needs the height for the form. */}
        <div className="[@media(max-height:32rem)]:hidden">
          <DialogStepper labels={STEPS} current={step} />
        </div>
        <DialogTitle ref={title} tabIndex={-1} className="text-2xl font-bold outline-none">
          {step === 2 ? "Thank you" : "Report a bug"}
        </DialogTitle>
        <DialogDescription className="[@media(max-height:32rem)]:sr-only">
          {step === 0 && "Tell us what went wrong or what you would like. No account is needed."}
          {step === 1 &&
            "Check what will be sent. Nothing leaves your computer before you press Send."}
          {step === 2 && "Your report is now a public issue that the developers will read."}
        </DialogDescription>
      </DialogHeader>

      <DialogBody key={step} className="gap-3 px-6 pb-3 md:px-9">
        {step === 0 && (
          <>
            <p className="rounded-xl border bg-card p-3 text-sm">
              <strong>Your report is public:</strong> anyone can read it on GitHub. Leave out
              private details. For a security problem, do not report it here:{" "}
              <ExternalLink href={CONTACT_MAILTO} className="underline">
                write to {PROJECT.email}
              </ExternalLink>
              .
            </p>
            <ToggleGroup
              type="single"
              aria-label="Kind of report"
              value={draft.kind}
              onValueChange={(value) => value && set({ kind: value as ReportKind })}
              className="w-full gap-2"
            >
              {REPORT_KINDS.map(({ value, label }) => (
                <ToggleGroupItem
                  key={value}
                  value={value}
                  className="h-9 flex-1 rounded-lg border border-border bg-card text-sm font-semibold data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                >
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Field label="Title">
              {(id) => (
                <Input
                  id={id}
                  value={draft.title}
                  maxLength={LIMITS.maxTitle}
                  placeholder="Short summary"
                  onChange={(event) => set({ title: event.target.value })}
                  className="bg-card"
                />
              )}
            </Field>
            <Field label="What happened">
              {(id) => (
                <Textarea
                  id={id}
                  value={draft.description}
                  maxLength={LIMITS.maxText}
                  rows={4}
                  placeholder="What did you do, what did you expect, what happened instead?"
                  onChange={(event) => set({ description: event.target.value })}
                  className="bg-card"
                />
              )}
            </Field>
            <Field label="Steps to reproduce (optional)">
              {(id) => (
                <Textarea
                  id={id}
                  value={draft.steps}
                  maxLength={LIMITS.maxText}
                  rows={3}
                  onChange={(event) => set({ steps: event.target.value })}
                  className="bg-card"
                />
              )}
            </Field>
            <Field
              label="E-mail (optional)"
              hint="Only if you want an answer by e-mail. It is public, like the rest of the report."
            >
              {(id, describedBy) => (
                <Input
                  id={id}
                  type="email"
                  value={draft.contact}
                  maxLength={LIMITS.maxContact}
                  aria-describedby={describedBy}
                  onChange={(event) => set({ contact: event.target.value })}
                  className="bg-card"
                />
              )}
            </Field>
          </>
        )}

        {step === 1 && (
          <>
            <fieldset className="flex flex-col gap-2 rounded-xl border bg-card p-3">
              <legend className="sr-only">Details to attach</legend>
              <p aria-hidden="true" className="font-semibold">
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
            <section aria-label="Preview of the issue" className="flex flex-col gap-1.5">
              <p className="font-semibold">Preview</p>
              <div
                // Scrolls on its own, so the keyboard has to reach it.
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
                tabIndex={0}
                role="group"
                aria-label="Issue text"
                className="max-h-48 overflow-y-auto rounded-xl border bg-card p-3"
              >
                <p className="font-bold break-words">{report.title}</p>
                <pre className="mt-2 font-sans break-words whitespace-pre-wrap">{body}</pre>
              </div>
            </section>
          </>
        )}

        {step === 2 && outcome?.status === "sent" && (
          <p role="status" className="rounded-xl border bg-card p-4">
            Filed as issue number {outcome.number}.{" "}
            <ExternalLink href={outcome.url} className="font-semibold underline">
              View the issue
            </ExternalLink>
          </p>
        )}

        {((step === 1 && failed) || error) && (
          <div ref={failure} tabIndex={-1} className="flex flex-col gap-2 outline-none">
            {step === 1 && failed && (
              <div role="alert" className="flex flex-col gap-2 rounded-xl border bg-card p-3">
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
        {step === 0 && problem && hasText(draft) && (
          <p role="status" className="text-sm text-muted-foreground">
            {problem}
          </p>
        )}
      </DialogBody>

      <DialogFooter className="mt-0 flex-row justify-between border-t-0 bg-transparent px-6 pt-2 pb-5 sm:justify-between md:px-9">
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
            className="min-w-40 sm:min-w-52"
            disabled={sending || items === null}
            onClick={() => void send()}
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
