import { ArrowRightIcon, ExternalLinkIcon, SendIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import splashLeft from "@/assets/whats-new/splash-bottom-left.webp";
import splashRight from "@/assets/whats-new/splash-bottom-right.webp";
import { DIALOG_NEON, DialogStepper } from "@/components/ai/dialog-art";
import type { AppDialogProps } from "@/components/app-dialogs";
import { ExternalLink } from "@/components/external-link";
import {
  AlertDialog,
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
        className="absolute bottom-0 left-0 w-[38%] opacity-30 dark:opacity-60"
      />
      <img
        src={splashRight}
        alt=""
        className="absolute right-0 bottom-0 w-[26%] opacity-30 dark:opacity-60"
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
  onClose,
}: {
  prefill: ReportPrefill;
  /** Whether closing now would lose something the user typed. */
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<ReportDraft>({ ...EMPTY_DRAFT, ...prefill });
  const [items, setItems] = useState<DiagnosticItem[] | null>(null);
  const [removed, setRemoved] = useState<ReadonlySet<DiagnosticKey>>(new Set());
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<Submitted | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dirty = hasText(draft) && outcome?.status !== "sent";
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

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
        <DialogStepper labels={STEPS} current={step} />
        <DialogTitle className="text-2xl font-bold">
          {step === 2 ? "Thank you" : "Report a bug"}
        </DialogTitle>
        <DialogDescription>
          {step === 0 && "Tell us what went wrong or what you would like. No account is needed."}
          {step === 1 &&
            "Check what will be sent. Nothing leaves your computer before you press Send."}
          {step === 2 && "Your report is now a public issue that the developers will read."}
        </DialogDescription>
      </DialogHeader>

      <DialogBody className="gap-3 px-6 pb-3 md:px-9">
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
          <p className="rounded-xl border bg-card p-4">
            Filed as issue number {outcome.number}.{" "}
            <ExternalLink href={outcome.url} className="font-semibold underline">
              View the issue
            </ExternalLink>
          </p>
        )}

        {step === 1 && outcome && outcome.status !== "sent" && (
          <div role="alert" className="flex flex-col gap-2 rounded-xl border bg-card p-3">
            <p>
              {outcome.status === "rate-limited"
                ? "Too many reports were sent. Please try again later."
                : "The report could not be sent from the app. You can open it in your browser instead (a GitHub account is needed)."}
            </p>
            {outcome.status === "unavailable" && (
              <Button variant="outline" className="self-start" onClick={() => void openInBrowser()}>
                <ExternalLinkIcon aria-hidden="true" />
                Open in browser
              </Button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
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
          className={cn("min-w-28 bg-card", step === 2 && "invisible")}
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
          <Button size="lg" className="min-w-52" disabled={!!problem} onClick={() => setStep(1)}>
            Review
            <ArrowRightIcon aria-hidden="true" />
          </Button>
        )}
        {step === 1 && (
          <Button
            size="lg"
            className="min-w-52"
            disabled={sending || items === null}
            onClick={() => void send()}
          >
            <SendIcon aria-hidden="true" />
            {sending ? "Sending…" : "Send"}
          </Button>
        )}
        {step === 2 && (
          <Button size="lg" className="min-w-52" onClick={onClose}>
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
  const [confirming, setConfirming] = useState(false);

  const close = () => {
    setConfirming(false);
    setDirty(false);
    onOpenChange(false);
  };
  const requestClose = () => (dirty ? setConfirming(true) : close());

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
          {open && <ReportFlow prefill={prefill} onDirtyChange={setDirty} onClose={requestClose} />}
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your report?</AlertDialogTitle>
            <AlertDialogDescription>
              It has not been sent. What you typed will be lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Keep writing
            </Button>
            <Button variant="destructive" onClick={close}>
              Discard
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
