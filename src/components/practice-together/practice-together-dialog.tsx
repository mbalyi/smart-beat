import {
  BanIcon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  GlobeIcon,
  LogOutIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  UserCheckIcon,
  UserXIcon,
  UsersIcon,
  WifiIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { DirectConnectionHelp } from "@/components/practice-together/direct-connection-help";
import { OtherNetworks } from "@/components/practice-together/other-networks";
import {
  CARD,
  CHOICE,
  TogetherContent,
  TogetherFrame,
} from "@/components/practice-together/together-frame";
import { SyncQualityBadge } from "@/components/practice-together/sync-quality";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ConnectionKind, PracticeTogether } from "@/hooks/use-practice-together";
import { MAX_PLAYERS, type TogetherKind } from "@/lib/practice-together/protocol";
import {
  KIND_LABEL,
  caretAfter,
  cleanCode,
  codeCharsBefore,
  codeProblem,
  groupCode,
  type CodeProblem,
} from "@/lib/practice-together/room-code";
import { sourceReasonText } from "@/lib/practice-together/source-transfer";
import {
  QUALITY_CHOICES,
  QUALITY_HINTS,
  QUALITY_LABELS,
  type QualityChoice,
} from "@/lib/practice-together/quality-presets";
import type { PeerInfo } from "@/lib/practice-together/session";

const STEPS = ["Choose", "Connect", "Play together"] as const;
const COWRITE_STEPS = ["Choose", "Connect", "Edit together"] as const;

/** Start a new session (share the open tab) or join one (the tab comes from the host). */
export type TogetherMode = "host" | "join";

/** Which step the session is on, for the stepper. */
function stepOf(together: PracticeTogether): number {
  const phase = together.state?.phase;
  if (!phase) return 0;
  if (phase === "synchronized" || phase === "reconnecting") return 2;
  if (phase === "closed" || phase === "failed") return 0;
  return 1;
}

export function PracticeTogetherDialog({
  open,
  onOpenChange,
  together,
  initialMode = "host",
  kind = "practice",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  together: PracticeTogether;
  /** What the first choice starts on; "join" when the dialog was opened to join a session. */
  initialMode?: TogetherMode;
  /**
   * Practice together, or Edit together (#281): what a session started here is for. A running
   * session shows its own kind (a guest takes the host's).
   */
  kind?: TogetherKind;
}) {
  const step = stepOf(together);
  const ended = together.state?.phase === "closed" || together.state?.phase === "failed";
  const mode = together.mode ?? kind;
  return (
    <TogetherFrame
      open={open}
      onOpenChange={onOpenChange}
      steps={mode === "cowrite" ? COWRITE_STEPS : STEPS}
      step={step}
      testId="practice-together-dialog"
      mode={mode}
    >
      {(!together.state || ended) && (
        <ChooseStep
          together={together}
          ended={ended}
          initialMode={initialMode}
          sessionKind={kind}
          onClose={() => onOpenChange(false)}
        />
      )}
      {together.state && !ended && step === 1 && (
        <ConnectStep together={together} onClose={() => onOpenChange(false)} />
      )}
      {together.state && !ended && step === 2 && (
        <PlayStep together={together} onClose={() => onOpenChange(false)} />
      )}
    </TogetherFrame>
  );
}

function Footer({ children, onClose }: { children?: React.ReactNode; onClose: () => void }) {
  return (
    <DialogFooter className="mt-0 flex-row flex-wrap justify-between gap-2 border-t-0 bg-transparent px-6 pt-2 pb-5 md:px-9">
      <Button
        type="button"
        variant="outline"
        size="lg"
        className="min-w-28 bg-card"
        onClick={onClose}
      >
        Close
      </Button>
      {children}
    </DialogFooter>
  );
}

// ----- 1. Choose -----------------------------------------------------------------------------

function ChooseStep({
  together,
  ended,
  initialMode,
  sessionKind,
  onClose,
}: {
  together: PracticeTogether;
  ended: boolean;
  initialMode: TogetherMode;
  /** What a session started or joined here is for (#281). */
  sessionKind: TogetherKind;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<TogetherMode>(initialMode);
  const [kind, setKind] = useState<ConnectionKind>("lan");
  const [code, setCode] = useState("");
  const [codeIssue, setCodeIssue] = useState<CodeProblem | null>(null);
  const [helping, setHelping] = useState(false);
  const nameId = useId();
  const codeId = useId();
  const codeIssueId = useId();
  const noInternetId = useId();
  const problem = ended ? together.state?.problem : null;

  // Starting or joining here ends the session that runs in another tab, for everybody in it: it is
  // asked once, so a stray Enter (in the name field, say) does not drop the guests.
  const [confirmEnd, setConfirmEnd] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (together.elsewhere && !confirmEnd) {
      setConfirmEnd(true);
      return;
    }
    if (mode === "host")
      return void (sessionKind === "cowrite"
        ? together.host(kind, "cowrite")
        : together.host(kind));
    // A code of the wrong length is not sent: the person is told what is wrong (#270).
    const issue = codeProblem(kind, code);
    setCodeIssue(issue);
    // The guest says what it came for: told so when the host's session is the other kind (#281).
    if (!issue) void together.join(kind, groupCode(code), sessionKind);
  };
  const chooseKind = (next: ConnectionKind) => {
    setKind(next);
    setCodeIssue(null);
  };

  if (helping) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <DialogBody className="px-6 pb-4 md:px-9">
          <TogetherContent>
            <DirectConnectionHelp />
          </TogetherContent>
        </DialogBody>
        <Footer onClose={onClose}>
          <Button type="button" size="lg" className="sm:min-w-52" onClick={() => setHelping(false)}>
            Back to the connection
          </Button>
        </Footer>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
      <DialogBody className="px-6 pb-4 md:px-9">
        <TogetherContent>
          {(problem || together.error) && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive"
            >
              {together.error ?? problem?.message}
            </p>
          )}
          {together.lastSession && !together.elsewhere && <RejoinRow together={together} />}
          {together.elsewhere && <ElsewhereCard together={together} />}
          <div className={cn(CARD, "flex flex-col gap-4")}>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={nameId} className="text-sm font-semibold">
                Your name
              </label>
              <Input
                id={nameId}
                value={together.name}
                maxLength={40}
                onChange={(event) => together.setName(event.target.value)}
              />
            </div>
            <ToggleGroup
              type="single"
              variant="default"
              spacing={2}
              aria-label="What do you want to do?"
              value={mode}
              onValueChange={(value) => value && setMode(value as TogetherMode)}
              className="flex-wrap gap-2"
            >
              <ToggleGroupItem value="host" className={CHOICE}>
                <UsersIcon data-icon="inline-start" />
                Start a new session
              </ToggleGroupItem>
              <ToggleGroupItem value="join" className={CHOICE}>
                <UserCheckIcon data-icon="inline-start" />
                Join an existing session
              </ToggleGroupItem>
            </ToggleGroup>
            <p className="text-sm text-muted-foreground" data-testid="mode-hint">
              {mode === "host"
                ? sessionKind === "cowrite"
                  ? "You host: up to nine other players get this tab from you if they do not have it yet. Everyone can edit it, and each of you plays it on your own or all together."
                  : "You host: up to nine other players get this tab from you if they do not have it yet, and you start and stop for all of you."
                : "You join the host's session with its code. The tab comes from the host, so you do not need to have it."}
            </p>
            <ToggleGroup
              type="single"
              variant="default"
              spacing={2}
              aria-label="Where are you?"
              value={kind}
              onValueChange={(value) => value && chooseKind(value as ConnectionKind)}
              className="flex-wrap gap-2"
            >
              <ToggleGroupItem value="lan" className={CHOICE}>
                <WifiIcon data-icon="inline-start" />
                Same network
              </ToggleGroupItem>
              <ToggleGroupItem
                value="internet"
                disabled={!together.internetAvailable}
                className={CHOICE}
                aria-describedby={together.internetAvailable ? undefined : noInternetId}
              >
                <GlobeIcon data-icon="inline-start" />
                Over the internet
              </ToggleGroupItem>
            </ToggleGroup>
            {!together.internetAvailable && (
              <p id={noInternetId} className="text-sm text-muted-foreground">
                Over the internet is not available: it needs the online connection service, which
                this build does not include.
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {kind === "lan"
                ? "All the computers on the same Wi-Fi or cable. The best choice: it is the steadiest and nothing leaves your network."
                : "Connects through a small meeting service, then talks directly. A public address lookup server is contacted, and a strict firewall can block it."}
            </p>
            {kind === "lan" && (
              <Button
                type="button"
                variant="link"
                className="h-auto justify-start p-0 text-left whitespace-normal"
                onClick={() => setHelping(true)}
              >
                Need a direct connection? (no router, cable or hotspot)
              </Button>
            )}
            {mode === "join" && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={codeId} className="text-sm font-semibold">
                  Room code
                </label>
                <RoomCodeInput
                  id={codeId}
                  value={code}
                  placeholder={kind === "lan" ? "ABCD-EFGH-JKMN-PQRS-TVWX" : "ABCD-EFGH"}
                  describedBy={codeIssue ? codeIssueId : undefined}
                  onChange={(next) => {
                    setCode(next);
                    setCodeIssue(null);
                  }}
                />
                {codeIssue && (
                  <div className="flex flex-col items-start gap-2" data-testid="code-problem">
                    <p id={codeIssueId} role="alert" className="text-sm text-destructive">
                      {codeIssue.message}
                    </p>
                    {codeIssue.reason === "other-kind" &&
                      (codeIssue.other === "lan" || together.internetAvailable) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => chooseKind(codeIssue.other)}
                        >
                          Switch to {KIND_LABEL[codeIssue.other]}
                        </Button>
                      )}
                  </div>
                )}
              </div>
            )}
          </div>
        </TogetherContent>
      </DialogBody>
      <Footer onClose={onClose}>
        {confirmEnd && together.elsewhere && (
          <p role="alert" className="basis-full text-sm text-destructive" data-testid="confirm-end">
            This ends the session that is running in another tab, for everybody in it. Choose again
            to confirm.
          </p>
        )}
        <Button
          type="submit"
          size="lg"
          className="sm:min-w-52"
          disabled={together.starting || (mode === "join" && code.trim() === "")}
        >
          {together.starting
            ? "Connecting…"
            : confirmEnd
              ? "End the running session and continue"
              : mode === "host"
                ? "Start a session"
                : "Join the session"}
        </Button>
      </Footer>
    </form>
  );
}

/**
 * The room code field: it groups the code as it is typed or pasted (a hyphen after every 4
 * characters), keeps the caret after the same letter or digit, and lets Backspace and Delete step
 * over a hyphen to the character beyond it (#270).
 */
function RoomCodeInput({
  id,
  value,
  placeholder,
  describedBy,
  onChange,
}: {
  id: string;
  value: string;
  placeholder: string;
  describedBy?: string;
  onChange: (value: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // Where the caret goes once the grouped value is on screen: after this many letters and digits.
  const caret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const input = ref.current;
    if (!input || caret.current === null) return;
    const at = caretAfter(input.value, caret.current);
    caret.current = null;
    if (document.activeElement === input) input.setSelectionRange(at, at);
  });

  const update = (raw: string, before: number) => {
    const grouped = groupCode(raw);
    const input = ref.current;
    if (grouped === value && input) {
      // Only a space or a dash was typed: nothing re-renders, so the field is put back here.
      input.value = grouped;
      const at = caretAfter(grouped, before);
      input.setSelectionRange(at, at);
      return;
    }
    caret.current = before;
    onChange(grouped);
  };

  const change = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    update(raw, codeCharsBefore(raw, event.target.selectionStart ?? raw.length));
  };

  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const at = input.selectionStart;
    if (at === null || at !== input.selectionEnd) return;
    // The browser would only take the hyphen away, and grouping puts it straight back.
    const back = event.key === "Backspace" && at > 0 && value[at - 1] === "-";
    const forward = event.key === "Delete" && value[at] === "-";
    if (!back && !forward) return;
    event.preventDefault();
    const clean = cleanCode(value);
    const before = codeCharsBefore(value, at);
    if (back) update(clean.slice(0, before - 1) + clean.slice(before), before - 1);
    else update(clean.slice(0, before) + clean.slice(before + 1), before);
  };

  return (
    <Input
      ref={ref}
      id={id}
      value={value}
      autoComplete="off"
      autoCapitalize="characters"
      spellCheck={false}
      placeholder={placeholder}
      aria-describedby={describedBy}
      aria-invalid={describedBy ? true : undefined}
      className="font-mono tracking-wider uppercase"
      onChange={change}
      onKeyDown={keyDown}
    />
  );
}

// ----- 2. Connect ----------------------------------------------------------------------------

function ConnectStep({ together, onClose }: { together: PracticeTogether; onClose: () => void }) {
  const state = together.state!;
  const [copied, setCopied] = useState(false);
  const isHost = state.role === "host";
  const code = together.hostCode?.code ?? "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The code is on screen to read out.
    }
  };

  return (
    <>
      <DialogBody className="px-6 pb-4 md:px-9">
        <TogetherContent>
          <div className={cn(CARD, "flex flex-col gap-3")} aria-live="polite">
            {isHost ? (
              <>
                <h3 className="text-base font-semibold">Give this code to the other players</h3>
                <div className="flex items-center gap-2" data-testid="room-code-row">
                  <output
                    data-testid="room-code"
                    className="min-w-0 rounded-lg border bg-background px-3 py-2 font-mono text-lg font-bold tracking-wider break-all sm:text-xl"
                  >
                    {code}
                  </output>
                  <Tip label={copied ? "Copied" : "Copy the code"}>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="shrink-0"
                      aria-label={copied ? "Copied" : "Copy"}
                      data-testid="copy-code"
                      onClick={() => void copy()}
                    >
                      {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                    </Button>
                  </Tip>
                </div>
                {together.hostCode?.address && (
                  <p className="text-sm text-muted-foreground">
                    Listening on {together.hostCode.address}. If the other computer cannot connect,
                    check that a firewall is not blocking Smart Beat.
                  </p>
                )}
                <OtherNetworks networks={together.hostCode?.others ?? []} />
                {state.phase === "waiting" && (
                  <p role="status" className="text-sm">
                    Waiting for the other players… Up to {MAX_PLAYERS - 1} can join, one by one.
                  </p>
                )}
                <ApprovalCard together={together} />
              </>
            ) : (
              <p role="status" className="text-sm">
                {state.phase === "syncing" && state.peerName
                  ? `Connected to ${state.peerName}. Matching the clocks…`
                  : "Connecting to the host…"}
              </p>
            )}
            {state.phase === "syncing" && isHost && state.peerName && !together.approval && (
              <p role="status" className="text-sm">
                {state.peerName} joined. Matching the clocks…
              </p>
            )}
            <TransferLine transfer={together.transfer} />
            <AudioFilesLine sources={together.sources} />
            {state.problem && <Problem message={state.problem.message} />}
          </div>
        </TogetherContent>
      </DialogBody>
      <Footer onClose={onClose}>
        <Button
          type="button"
          size="lg"
          variant="outline"
          className="bg-card sm:min-w-52"
          onClick={() => together.leave()}
        >
          Cancel session
        </Button>
      </Footer>
    </>
  );
}

/** A player asks the host to let it in (the host sees them one at a time). */
/**
 * Moves the keyboard focus to `ref` when an inline question appears, and back to where it was when
 * the question goes away (a keyboard user is not left tabbing past the rows to reach it).
 */
function useQuestionFocus(ref: RefObject<HTMLButtonElement | null>) {
  useEffect(() => {
    const before = document.activeElement;
    ref.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [ref]);
}

function ApprovalCard({ together }: { together: PracticeTogether }) {
  const first = useRef<HTMLButtonElement>(null);
  useQuestionFocus(first);
  if (!together.approval) return null;
  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      aria-label="Let this player in?"
      className="flex flex-col gap-3 rounded-lg border border-primary/60 p-3"
    >
      <p className="text-sm">
        <span className="font-semibold">{together.approval.name}</span> wants to join.
        {together.approvalsWaiting > 0 &&
          ` ${together.approvalsWaiting} more ${together.approvalsWaiting === 1 ? "is" : "are"} waiting.`}
      </p>
      <div className="flex gap-2">
        <Button ref={first} type="button" size="sm" onClick={() => together.approval?.answer(true)}>
          Let in
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => together.approval?.answer(false)}
        >
          Decline
        </Button>
      </div>
    </div>
  );
}

/**
 * A session is running in another tab of this app. The host can bring this tab into it (everybody
 * follows to it, and they still play one tab at a time); a guest follows the host without asking.
 */
function ElsewhereCard({ together }: { together: PracticeTogether }) {
  const elsewhere = together.elsewhere!;
  const tabs = `${elsewhere.tabs} ${elsewhere.tabs === 1 ? "tab" : "tabs"}`;
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (elsewhere.role === "guest") {
    return (
      <div className={cn(CARD, "flex flex-col gap-1.5")} data-testid="live-elsewhere">
        <p className="text-sm font-semibold">You are in a session in another tab</p>
        <p className="text-sm text-muted-foreground">
          {tabs} in it. The host's tab comes to you; joining or starting a session here ends it.
        </p>
      </div>
    );
  }
  return (
    <div className={cn(CARD, "flex flex-col gap-3")} data-testid="live-elsewhere">
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-semibold">A session is running in another tab</p>
        <p className="text-sm text-muted-foreground">
          {tabs} in it. Add this tab and everybody follows to it when you show it; you play one tab
          at a time, as usual. Starting a new session below ends the running one.
        </p>
      </div>
      <div>
        {/* Not disabled while it works, so the focus stays on the button. The primary action of
            the dialog is the one in the footer. */}
        <Button
          type="button"
          size="lg"
          variant="outline"
          aria-disabled={adding}
          onClick={() => {
            if (adding) return;
            setAdding(true);
            setFailed(null);
            Promise.resolve(together.addToSession?.())
              .catch((e: unknown) =>
                setFailed(e instanceof Error ? e.message : "This tab could not be added."),
              )
              .finally(() => setAdding(false));
          }}
        >
          <PlusIcon aria-hidden="true" />
          {adding ? "Adding…" : "Add this tab to the session"}
        </Button>
        {failed && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {failed}
          </p>
        )}
      </div>
    </div>
  );
}

/** A guest that dropped out (or was removed) can try the session it was in again. */
function RejoinRow({ together }: { together: PracticeTogether }) {
  const last = together.lastSession!;
  return (
    <div
      className={cn(CARD, "flex flex-wrap items-center justify-between gap-3")}
      data-testid="rejoin"
    >
      <p className="min-w-0 flex-1 text-sm">
        {last.host ? `You were in ${last.host}'s session.` : "You were in a session."} Something
        went wrong? Join it again.
      </p>
      <Button
        type="button"
        size="sm"
        disabled={together.starting}
        onClick={() => void together.rejoin()}
      >
        <RotateCcwIcon data-icon="inline-start" />
        Rejoin
      </Button>
    </div>
  );
}

/** The tab on its way between the two computers: the host sends it, the guest receives it. */
function TransferLine({ transfer }: { transfer: PracticeTogether["transfer"] }) {
  const id = useId();
  if (!transfer) return null;
  const done = transfer.done >= transfer.total && transfer.total > 0;
  const label = done
    ? transfer.direction === "send"
      ? `Sent "${transfer.name}".`
      : `Received "${transfer.name}".`
    : transfer.direction === "send"
      ? `Sending "${transfer.name}" to the other player…`
      : `Receiving "${transfer.name}" from the host…`;
  return (
    <div className="flex flex-col gap-1.5" data-testid="tab-transfer">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <progress
        id={id}
        value={transfer.done}
        max={Math.max(transfer.total, 1)}
        className="h-2 w-full overflow-hidden rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
      />
    </div>
  );
}

/**
 * The audio files of the lanes on their way between the computers (each file moves once). Nobody
 * starts until everyone has every file, so what is still missing is said here.
 */
function AudioFilesLine({ sources }: { sources: PracticeTogether["sources"] }) {
  const { transfers, failed, complete } = sources.state;
  const waiting = !complete && failed.length === 0;
  const idle = transfers.length === 0 && failed.length === 0 && complete;
  return (
    <>
      {/* Always there, so a change of its text is announced (a region that appears with its text is often not). */}
      <p role="status" className="sr-only" data-testid="audio-files-status">
        {waiting ? "Waiting for the audio files." : ""}
      </p>
      {!idle && (
        <div className="flex flex-col gap-1.5" data-testid="audio-files">
          <ul className="flex flex-col gap-1.5">
            {transfers.map((t) => {
              const percent = t.size > 0 ? Math.min(100, Math.floor((t.done / t.size) * 100)) : 0;
              const label =
                t.direction === "out"
                  ? `Sending ${t.name}… ${percent} %`
                  : `Getting ${t.name}… ${percent} %`;
              return (
                <li key={`${t.direction}:${t.peer}:${t.id}`} className="flex flex-col gap-1">
                  <span className="text-sm">{label}</span>
                  <progress
                    aria-label={label}
                    value={t.done}
                    max={Math.max(t.size, 1)}
                    className="h-2 w-full overflow-hidden rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
                  />
                </li>
              );
            })}
            {failed.map((f) => (
              <li key={f.id} role="alert" className="text-sm text-destructive">
                Couldn&apos;t share {f.name}: {sourceReasonText(f.reason)}.
              </li>
            ))}
          </ul>
          {waiting && (
            <p className="text-sm text-muted-foreground">
              Waiting for the audio files. Nobody starts until everyone has every file.
            </p>
          )}
        </div>
      )}
    </>
  );
}

function Problem({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive"
    >
      {message}
    </p>
  );
}

// ----- 3. Play together ----------------------------------------------------------------------

function PlayStep({ together, onClose }: { together: PracticeTogether; onClose: () => void }) {
  const state = together.state!;
  const isHost = state.role === "host";
  const selectId = useId();
  const editId = useId();
  const [confirm, setConfirm] = useState<{ peer: PeerInfo; how: "kick" | "ban" } | null>(null);
  const peers = isHost ? (state.peers ?? []) : [];
  const cowrite = together.mode === "cowrite";
  return (
    <>
      <DialogBody className="px-6 pb-4 md:px-9">
        <TogetherContent>
          {state.problem && <Problem message={state.problem.message} />}
          {isHost && <ApprovalCard together={together} />}
          <div className={cn(CARD, "flex flex-col gap-3")}>
            <h3 className="text-base font-semibold">
              In the session
              {isHost && (
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  {peers.length + 1} of {MAX_PLAYERS} players
                </span>
              )}
            </h3>
            <ul className="flex flex-col gap-2">
              <li className="flex items-center justify-between gap-3" data-testid="peer-you">
                <span>
                  {together.name} <span className="text-muted-foreground">(you, {state.role})</span>
                </span>
                {isHost ? (
                  <span className="text-sm text-muted-foreground">Session clock</span>
                ) : (
                  <SyncQualityBadge quality={state.quality} />
                )}
              </li>
              {isHost ? (
                peers.map((peer) => (
                  <GuestRow
                    key={peer.id}
                    peer={peer}
                    access={editAccess(together, peer.id)}
                    asks={together.edit.requests.some((request) => request.id === peer.id)}
                    onAnswer={(ok) => together.edit.answerRequest(peer.id, ok)}
                    onKick={() => setConfirm({ peer, how: "kick" })}
                    onBan={() => setConfirm({ peer, how: "ban" })}
                  />
                ))
              ) : (
                <li className="flex items-center justify-between gap-3" data-testid="peer-other">
                  <span>{state.peerName ?? "Other player"}</span>
                  <span className="text-sm text-muted-foreground">Session clock</span>
                </li>
              )}
            </ul>
            {confirm && (
              <ConfirmRemoval
                peer={confirm.peer}
                how={confirm.how}
                onCancel={() => setConfirm(null)}
                onConfirm={() => {
                  if (confirm.how === "kick") together.kick(confirm.peer.id);
                  else together.ban(confirm.peer.id);
                  setConfirm(null);
                }}
              />
            )}
            {isHost && state.listening === false && (
              <p className="text-sm text-muted-foreground">
                New players can no longer join. The players already in stay connected.
              </p>
            )}
            {isHost && peers.length === 0 && (
              <p role="status" className="text-sm">
                Everyone has left. The code still works: {together.hostCode?.code}
              </p>
            )}
            <dl className="grid grid-cols-3 gap-2 text-sm">
              <Stat
                label={peers.length > 1 ? "Slowest round trip" : "Round trip"}
                value={`${Math.round(state.latency.p50)} ms`}
              />
              <Stat label="Starts ahead by" value={`${state.leadMs} ms`} />
              <Stat
                label="Drift"
                value={state.peer ? `${Math.round(state.peer.driftMs)} ms` : "—"}
              />
            </dl>
            <TransferLine transfer={together.transfer} />
            <AudioFilesLine sources={together.sources} />
            {(together.tabsInSession ?? 0) > 1 && (
              <p className="text-sm text-muted-foreground" data-testid="tabs-in-session">
                {together.tabsInSession} tabs are in this session.{" "}
                {isHost
                  ? "The one you show is the one that plays."
                  : "The host chooses which one plays."}
              </p>
            )}
            {isHost && peers.length > 0 && (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={together.syncTab}
                  disabled={!!together.transfer && together.transfer.done < together.transfer.total}
                >
                  <RefreshCwIcon aria-hidden="true" />
                  Sync tab
                </Button>
                <span className="text-sm text-muted-foreground">
                  Sends your tab to everyone again.
                </span>
              </div>
            )}
            {isHost && together.edit.live && (
              <div className="flex items-start justify-between gap-4" data-testid="allow-everyone">
                <div className="flex flex-col gap-0.5">
                  <label htmlFor={editId} className="text-sm font-semibold">
                    Allow everyone to edit
                  </label>
                  <p id={`${editId}-hint`} className="text-sm text-muted-foreground">
                    {cowrite
                      ? "Players join able to edit: set any of them to View above, or turn this on to let everyone edit. Turned off, each player has their own setting again."
                      : "Players join view-only: set View or Edit for each of them above, or turn this on to let everyone edit. Turned off, each player has their own setting again."}
                  </p>
                </div>
                <Switch
                  id={editId}
                  aria-describedby={`${editId}-hint`}
                  checked={together.edit.allowEveryone}
                  onCheckedChange={together.edit.setAllowEveryone}
                />
              </div>
            )}
            {!isHost && (
              <p className="text-sm text-muted-foreground" data-testid="guest-edit-status">
                {together.edit.editable
                  ? "You can edit the tab along with the host. Your undo only takes back your own edits."
                  : together.edit.live
                    ? together.edit.asking
                      ? "You can view the tab. You asked the host for edit access."
                      : together.edit.canAsk
                        ? "You can view the tab. The host decides who can edit it: try an edit, then choose Request edit access."
                        : "You can view the tab. The host decides who can edit it."
                    : "You follow the host's tab."}
              </p>
            )}
            {cowrite && !isHost && (
              <p className="text-sm font-semibold" data-testid="session-kind">
                This is an Edit together session.
              </p>
            )}
            <p className="text-sm text-muted-foreground" data-testid="transport-hint">
              {cowrite
                ? "Play in the toolbar plays only on your computer. Play together starts all of you at once, with the host's speed, loop and metronome; anyone can pause or stop it. Your tracks, mute and solo stay your own."
                : isHost
                  ? "Press Play in the toolbar: all of you start together. Pause, Stop, speed, loop, metronome and count-in are shared. Your tracks, mute and solo stay your own."
                  : "Press Play or Stop in the toolbar: the host starts everyone at the same moment. The speed, loop, metronome and count-in follow the host. Your tracks, mute and solo stay your own."}
            </p>
          </div>
          <div className={cn(CARD, "flex flex-col gap-2")}>
            <label htmlFor={selectId} className="text-sm font-semibold">
              Audio quality
            </label>
            <Select
              value={together.quality}
              onValueChange={(value) => together.setQuality(value as QualityChoice)}
            >
              <SelectTrigger id={selectId} className="w-full sm:w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {QUALITY_CHOICES.map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {QUALITY_LABELS[choice]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-sm text-muted-foreground">
              {QUALITY_HINTS[together.quality]}
              {together.quality === "auto" && ` Now using ${QUALITY_LABELS[state.preset]}.`} The
              sound is always made on your own computer.
            </p>
          </div>
        </TogetherContent>
      </DialogBody>
      <Footer onClose={onClose}>
        <Button
          type="button"
          size="lg"
          variant="outline"
          className="bg-card sm:min-w-52"
          onClick={() => together.leave()}
        >
          <LogOutIcon data-icon="inline-start" />
          Leave session
        </Button>
      </Footer>
    </>
  );
}

const PHASE_TEXT: Partial<Record<PeerInfo["phase"], string>> = {
  approving: "Waiting to be let in",
  syncing: "Matching the clocks…",
  reconnecting: "Connection lost: can rejoin",
};

/** What the host can do about one guest's editing: null when that guest does not edit along. */
interface EditAccess {
  canEdit: boolean;
  /** "Allow everyone" is on: the player's own setting does not apply now. */
  everyone: boolean;
  set(on: boolean): void;
}

function editAccess(together: PracticeTogether, id: string): EditAccess | null {
  const edit = together.edit;
  const guest = edit.live ? edit.guests.find((g) => g.id === id) : undefined;
  if (!guest) return null;
  return {
    canEdit: edit.allowEveryone || guest.granted,
    everyone: edit.allowEveryone,
    set: (on) => edit.setSeatCanEdit(id, on),
  };
}

/** View or Edit for one guest (#271). */
function AccessToggle({ name, access }: { name: string; access: EditAccess }) {
  // While "Allow everyone" is on, every player edits: the control shows that and is locked (the
  // switch's own hint says why).
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      role="group"
      aria-label={`Edit access for ${name}`}
      value={access.canEdit ? "edit" : "view"}
      disabled={access.everyone}
      onValueChange={(value) => value && access.set(value === "edit")}
      data-testid="edit-access"
    >
      <ToggleGroupItem value="view" aria-label={`${name} can view`}>
        <EyeIcon aria-hidden="true" />
        View
      </ToggleGroupItem>
      <ToggleGroupItem value="edit" aria-label={`${name} can edit`}>
        <PencilIcon aria-hidden="true" />
        Edit
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

/** One guest of the host: who, how well in sync, View or Edit, and the buttons to remove it. */
function GuestRow({
  peer,
  access,
  asks = false,
  onAnswer,
  onKick,
  onBan,
}: {
  peer: PeerInfo;
  access: EditAccess | null;
  /** The guest asked for edit access and waits for the host's answer (#274). */
  asks?: boolean;
  onAnswer?: (ok: boolean) => void;
  onKick: () => void;
  onBan: () => void;
}) {
  const error = peer.peer?.errorMs;
  const synced = peer.phase === "synchronized" && error !== undefined;
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
      data-testid="peer-other"
      data-peer={peer.id}
      data-phase={peer.phase}
    >
      <span className="min-w-0 break-words">{peer.name}</span>
      <span className="flex items-center gap-2">
        {synced ? (
          <SyncQualityBadge
            quality={{
              errorMs: error,
              bucket: error <= 5 ? "excellent" : error <= 15 ? "good" : "unstable",
            }}
          />
        ) : (
          <span className="text-sm text-muted-foreground">
            {PHASE_TEXT[peer.phase] ?? "Matching the clocks…"}
          </span>
        )}
        {access && <AccessToggle name={peer.name} access={access} />}
        <Tip label={`Kick ${peer.name}`}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Kick ${peer.name}`}
            onClick={onKick}
          >
            <UserXIcon aria-hidden="true" />
          </Button>
        </Tip>
        <Tip label={`Ban ${peer.name}`}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Ban ${peer.name}`}
            onClick={onBan}
          >
            <BanIcon aria-hidden="true" />
          </Button>
        </Tip>
      </span>
      {asks && (
        <span
          className="flex basis-full flex-wrap items-center justify-end gap-2"
          data-testid="edit-request"
        >
          <span className="text-sm font-medium">Wants to edit</span>
          <Button
            type="button"
            size="sm"
            aria-label={`Allow ${peer.name} to edit`}
            onClick={() => onAnswer?.(true)}
          >
            Allow
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Deny ${peer.name}`}
            onClick={() => onAnswer?.(false)}
          >
            Deny
          </Button>
        </span>
      )}
    </li>
  );
}

/** Asks the host to confirm a kick or a ban before it happens. */
function ConfirmRemoval({
  peer,
  how,
  onCancel,
  onConfirm,
}: {
  peer: PeerInfo;
  how: "kick" | "ban";
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useQuestionFocus(cancel);
  return (
    <div
      role="alertdialog"
      aria-label={how === "kick" ? `Kick ${peer.name}?` : `Ban ${peer.name}?`}
      className="flex flex-col gap-3 rounded-lg border border-destructive/50 p-3"
    >
      <p className="text-sm">
        {how === "kick" ? (
          <>
            Remove <span className="font-semibold">{peer.name}</span> from the session? They can
            join again with the code.
          </>
        ) : (
          <>
            Ban <span className="font-semibold">{peer.name}</span> from this session? They cannot
            join again, even with the code. Starting a new session lets them in again.
          </>
        )}
      </p>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="destructive" onClick={onConfirm}>
          {how === "kick" ? `Kick ${peer.name}` : `Ban ${peer.name}`}
        </Button>
        <Button ref={cancel} type="button" size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-background/60 px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
