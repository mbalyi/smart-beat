import { FileAudioIcon, RadioIcon, RotateCcwIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";

import { LabeledSlider } from "@/components/labeled-slider";
import { ActivityLight } from "@/components/midi/midi-armed-bar";
import { ChoiceGroup, MidiCard, MidiDialog } from "@/components/midi/midi-dialog";
import { deviceLabel, useMidiDevices } from "@/components/midi/use-midi-devices";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { newPad } from "@/lib/audio-lanes/midi";
import {
  findPadForNote,
  movePadSlot,
  padBankDevice,
  padCells,
  presetPads,
  presetRoutes,
  resetPadMap,
  withPadNote,
  withRoute,
  type PadBoardPreset,
  type PadBoardView,
} from "@/lib/midi/pad-board";
import { DRUM_MIDI_MAP, MAIN_KIT } from "@/lib/score/drum-map";
import { errorText } from "@/lib/errors";
import {
  loadAudioSource,
  pickAudioFile,
  updateMidiDevice,
  type AudioLane,
  type AudioSource,
  type MidiDeviceSettings,
  type PadPlayback,
  type PadSlot,
} from "@/lib/tauri";
import { cn } from "@/lib/utils";

const BANKS = ["A", "B", "C", "D"] as const;
const DRUMS = [
  ...MAIN_KIT,
  ...Object.keys(DRUM_MIDI_MAP)
    .map(Number)
    .filter((k) => !MAIN_KIT.includes(k)),
];
/** How long the board waits after the last change before it writes the device (a slider drag). */
const LIVE_WRITE_MS = 150;

interface PadBoardEdit {
  device: MidiDeviceSettings | null;
  pads: PadSlot[];
}

/** A device the board changed: as it was when the board opened, and as it should be now. */
interface TouchedDevice {
  from: MidiDeviceSettings;
  to: MidiDeviceSettings;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The pad board (ADR 0006): your pad controller's pads as a grid that mirrors it (pad 1 bottom
 * left), each lit when you hit it; hitting a pad selects its cell. A pad sends its learned note,
 * else the bank's first note plus its place. On a drum lane a pad plays the drum the device's
 * pad map routes its note to (the pad map is saved with the device); on a pad bank lane it plays
 * the pad of the note it sends: a drum of the kit or a sample of your own with its playback,
 * tune, level, pan, choke group and effect sends (saved with the song). The board never changes
 * a lane's instrument.
 *
 * Every change is heard at once: the device is written a moment after it (the router reads it
 * for each note) and a pad bank's pads go on the lane (one undo step for the whole visit). Save
 * keeps what is live; Close, Escape or a click outside ask first and put everything back.
 */
export function PadBoardDialog({
  open,
  onOpenChange,
  lane,
  onPadsChange,
  onDiscardPads,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The MIDI lane the pads play (its pad bank or drums); null: only the device's pad map. */
  lane: AudioLane | null;
  /** Puts a pad bank lane's pads (and the sources of their samples) on the lane at once. */
  onPadsChange: (pads: PadSlot[], sources: AudioSource[]) => void;
  /** Takes the pad bank lane back to how it was when the board opened. */
  onDiscardPads: () => void;
}) {
  const { devices, setDevices, activity } = useMidiDevices(open);
  const connected = devices.filter((d) => d.connected);
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const device = devices.find((d) => d.name === deviceName) ?? connected[0] ?? null;
  const [edit, setEdit] = useState<PadBoardEdit | null>(null);
  const [sources, setSources] = useState<AudioSource[]>([]);
  const [bank, setBank] = useState(0);
  const [first, setFirst] = useState(36);
  const [selected, setSelected] = useState(0);
  const [learning, setLearning] = useState(false);
  const [seen, setSeen] = useState<number | null>(null);
  // The pad map before "Reset", so the reset can be taken back.
  const [resetFrom, setResetFrom] = useState<MidiDeviceSettings | null>(null);
  const [touched, setTouched] = useState<Record<string, TouchedDevice>>({});
  // A pad bank lane's pads before the first change (null: not changed).
  const [padsFrom, setPadsFrom] = useState<PadSlot[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  // What was last written to each device (JSON), and the writes in order.
  const written = useRef(new Map<string, string>());
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const padLane = lane?.instrument?.type === "pads";
  const lanePads = lane?.instrument?.type === "pads" ? lane.instrument.pads : [];
  const settings = edit?.device ?? device?.settings ?? null;
  const pads = edit?.pads ?? lanePads;
  const count = settings?.padLayout === "grid8" ? 8 : 16;
  const view: PadBoardView = { settings, pads, count, bank, first, padLane };
  const cells = padCells(view);
  const cell = cells[selected] ?? cells[0]!;
  const dirty =
    Object.values(touched).some((t) => !same(t.from, t.to)) ||
    (padsFrom !== null && !same(padsFrom, pads));

  if (activity && activity.at !== seen) {
    setSeen(activity.at);
    const fromDevice =
      !confirming && activity.kind === "note" && (!device || activity.device === device.name);
    if (fromDevice && learning) {
      // A hit while learning: the selected pad is the one that sends this note.
      setLearning(false);
      learn(activity.number);
    } else if (fromDevice) {
      // Any other hit selects the pad that sends it, so you see which pad is which.
      const found = findPadForNote(view, activity.number);
      if (found) {
        setBank(found.bank);
        setSelected(found.index);
      }
    }
  }

  function update(next: Partial<PadBoardEdit>) {
    const merged: PadBoardEdit = { device: settings, pads, ...next };
    setEdit(merged);
    if (padLane && next.pads) setPadsFrom((p) => p ?? pads);
    if (!device || !merged.device) return;
    // A pad bank hears each pad's own note: no remap for the notes its pads use.
    const to = padLane ? padBankDevice(merged.device, merged.pads) : merged.device;
    const from = device.settings;
    setTouched((t) => ({ ...t, [device.name]: { from: t[device.name]?.from ?? from, to } }));
  }

  // ----- live: the device a moment after each change, the pad bank's pads at once -----------
  const writeDevice = (next: MidiDeviceSettings, before: MidiDeviceSettings) => {
    const json = JSON.stringify(next);
    if (json === (written.current.get(next.name) ?? JSON.stringify(before))) return;
    written.current.set(next.name, json);
    writes.current = writes.current
      .then(() => updateMidiDevice(next))
      .then((list) => setDevices(list))
      .catch((e: unknown) =>
        toast.error("Couldn't change the pad map", { description: errorText(e) }),
      );
  };
  const writeTouched = useEffectEvent(() => {
    for (const t of Object.values(touched)) writeDevice(t.to, t.from);
  });
  const touchedKey = JSON.stringify(touched);
  useEffect(() => {
    if (touchedKey === "{}") return;
    timer.current = setTimeout(writeTouched, LIVE_WRITE_MS);
    return () => clearTimeout(timer.current);
  }, [touchedKey]);
  const editPads = edit?.pads;
  const pushPads = useEffectEvent(() => {
    if (padLane && editPads && editPads !== lanePads) onPadsChange(editPads, sources);
  });
  useEffect(() => pushPads(), [editPads, sources]);

  function learn(note: number) {
    if (!settings) return;
    const padNotes = withPadNote(settings.padNotes ?? [], cell.pad, note);
    if (padLane) {
      // The pad keeps its sound: its slot moves to the note it really sends.
      update({ device: { ...settings, padNotes }, pads: movePadSlot(pads, cell.sends, note) });
      return;
    }
    // The pad keeps what it plays, now from the note it really sends.
    const routes = settings.pads.filter((r) => r.from !== cell.sends);
    update({ device: { ...settings, padNotes, pads: withRoute(routes, note, cell.plays) } });
  }
  const setPad = (patch: Partial<PadSlot>) => {
    const existing = pads.find((p) => p.key === cell.sends);
    const slot = { ...(existing ?? newPad(cell.sends, `Pad ${cell.index + 1}`)), ...patch };
    update({ pads: [...pads.filter((p) => p.key !== cell.sends), slot] });
  };
  const setPlays = (to: number) => {
    if (!settings) return;
    update({ device: { ...settings, pads: withRoute(settings.pads, cell.sends, to) } });
  };
  const applyPreset = (preset: PadBoardPreset | null) => {
    if (padLane) {
      if (preset) update({ pads: presetPads(pads, cells, preset) });
      return;
    }
    if (!settings) return;
    update({ device: { ...settings, pads: presetRoutes(settings.pads, cells, preset, first) } });
  };
  const resetMap = () => {
    if (!settings) return;
    setResetFrom(settings);
    update({ device: resetPadMap(settings) });
  };
  const undoReset = () => {
    if (!resetFrom) return;
    update({ device: resetFrom });
    setResetFrom(null);
  };

  const finish = () => {
    clearTimeout(timer.current);
    written.current = new Map();
    setEdit(null);
    setSources([]);
    setLearning(false);
    setResetFrom(null);
    setTouched({});
    setPadsFrom(null);
    setConfirming(false);
    onOpenChange(false);
  };
  /** Save: what is live stays (the last device change is written now). */
  const save = () => {
    clearTimeout(timer.current);
    for (const t of Object.values(touched)) writeDevice(t.to, t.from);
    finish();
  };
  /** Everything goes back to how it was when the board opened. */
  const discard = () => {
    clearTimeout(timer.current);
    // Only a device that was written needs its settings back.
    for (const t of Object.values(touched)) {
      if (written.current.has(t.from.name)) writeDevice(t.from, t.from);
    }
    if (padsFrom !== null) onDiscardPads();
    finish();
  };
  /** Close, Escape, the corner X or a click outside: asks first when something changed. */
  const requestClose = () => (dirty ? setConfirming(true) : discard());

  const chooseSample = async () => {
    try {
      const path = await pickAudioFile();
      if (!path) return;
      const info = await loadAudioSource({ type: "file", path });
      const name = path.split(/[\\/]/).pop() ?? "sample";
      setSources((s) => [
        ...s.filter((x) => x.id !== info.id),
        { id: info.id, name, ext: info.ext, path, embedded: true },
      ]);
      setPad({ sourceId: info.id, name: name.replace(/\.[^.]+$/, ""), drum: undefined });
    } catch (error) {
      toast.error("Couldn't open the sample", { description: errorText(error) });
    }
  };

  const slot = pads.find((p) => p.key === cell.sends);
  const hasMap =
    !!settings && (settings.pads.length > 0 || settings.padNotes.some((n) => n <= 127));
  const rows = count === 16 ? 4 : 2;
  // Pad 1 is bottom left: the grid is drawn top row first.
  const order = Array.from({ length: rows }, (_, r) => rows - 1 - r).flatMap((r) =>
    Array.from({ length: 4 }, (_, c) => r * 4 + c),
  );

  return (
    <MidiDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : requestClose())}
      title="Pad board"
      description="Hit a pad to find it on the board, then choose what it plays: your next hit plays it. Save keeps your changes. Note repeat, velocity curves and pad modes are set on the controller itself."
      action="Save"
      testId="pad-board-dialog"
      onAction={save}
    >
      <MidiCard title="Your pad controller">
        {devices.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No MIDI device is connected. Plug in your pad controller (Bluetooth MIDI is paired in
            the Mac's Audio MIDI Setup first); it shows up here within a few seconds.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Pad controller"
                className="h-9 rounded-md border bg-card px-2 text-sm"
                value={device?.name ?? ""}
                onChange={(e) => {
                  // The other controller's changes are live already: they stay until Save.
                  setDeviceName(e.target.value);
                  setEdit((x) => (x ? { device: null, pads: x.pads } : null));
                  setResetFrom(null);
                }}
              >
                {devices.map((d) => (
                  <option key={d.name} value={d.name}>
                    {deviceLabel(d)}
                    {d.connected ? "" : " (not connected)"}
                  </option>
                ))}
              </select>
              <ChoiceGroup
                label="Pads"
                value={count === 16 ? "grid16" : "grid8"}
                options={[
                  { value: "grid16", label: "16 pads" },
                  { value: "grid8", label: "8 pads" },
                ]}
                onChange={(padLayout) => settings && update({ device: { ...settings, padLayout } })}
              />
              <ChoiceGroup
                label="Bank"
                value={String(bank)}
                options={BANKS.map((b, i) => ({ value: String(i), label: `Bank ${b}` }))}
                onChange={(b) => setBank(Number(b))}
              />
              <label className="flex items-center gap-1.5 text-sm">
                First note
                <input
                  type="number"
                  aria-label="Note the first pad sends"
                  className="h-9 w-16 rounded-md border bg-card px-2 text-sm"
                  min={0}
                  max={127}
                  value={first}
                  onChange={(e) =>
                    setFirst(Math.min(127, Math.max(0, Number(e.target.value) || 0)))
                  }
                />
              </label>
            </div>
            <p className="text-xs text-muted-foreground">
              Pad 1 of bank A sends the first note, the next pads the notes after it; each bank
              starts {count} notes higher. A pad you teach with Learn sends its own note.
            </p>
          </>
        )}
        {settings && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => applyPreset("kit")}>
              Drum kit layout
            </Button>
            <Button size="sm" variant="outline" onClick={() => applyPreset("perNote")}>
              One pad per note
            </Button>
            {!padLane && (
              <Button size="sm" variant="outline" onClick={() => applyPreset(null)}>
                As the controller sends
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={!hasMap} onClick={resetMap}>
              <RotateCcwIcon data-icon="inline-start" />
              Reset this controller's pad map
            </Button>
          </div>
        )}
        {resetFrom && (
          <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
            <span>The pad map is cleared: every pad sends its default note and plays it.</span>
            <Button size="sm" variant="outline" onClick={undoReset}>
              <Undo2Icon data-icon="inline-start" />
              Undo the reset
            </Button>
          </div>
        )}
      </MidiCard>

      <div role="group" aria-label="Pads" data-testid="pad-grid" className="grid grid-cols-4 gap-2">
        {order.map((i) => {
          const c = cells[i];
          if (!c) return null;
          const hit =
            activity?.kind === "note" &&
            activity.number === c.sends &&
            (!device || activity.device === device.name);
          return (
            <button
              key={i}
              type="button"
              aria-pressed={selected === i}
              onClick={() => setSelected(i)}
              className={cn(
                "relative flex h-20 flex-col items-start justify-between rounded-xl border-2 bg-card p-2 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                selected === i ? "border-primary" : "border-border hover:bg-accent",
              )}
            >
              <span className="flex w-full items-center justify-between text-xs text-muted-foreground">
                Pad {i + 1}
                {hit && <ActivityLight at={activity.at} />}
              </span>{" "}
              <span className="w-full truncate text-sm font-semibold">{c.label}</span>{" "}
              <span className="text-[10px] text-muted-foreground">note {c.sends}</span>
            </button>
          );
        })}
      </div>

      <MidiCard title={`Pad ${cell.index + 1}`}>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={learning ? "default" : "outline"}
            disabled={!settings}
            onClick={() => setLearning((l) => !l)}
          >
            <RadioIcon data-icon="inline-start" />
            {learning ? "Hit the pad on your controller…" : "Learn: hit the pad"}
          </Button>
          <span className="text-sm text-muted-foreground">It sends note {cell.sends}.</span>
        </div>
        {padLane ? (
          <PadSound
            slot={slot}
            onChange={setPad}
            onChooseSample={() => void chooseSample()}
            onClear={() => update({ pads: pads.filter((p) => p.key !== cell.sends) })}
          />
        ) : (
          <label className="flex items-center gap-2 text-sm">
            Plays
            <select
              aria-label={`Drum pad ${cell.index + 1} plays`}
              className="h-9 rounded-md border bg-card px-2 text-sm"
              value={cell.plays}
              disabled={!settings}
              onChange={(e) => setPlays(Number(e.target.value))}
            >
              {!DRUMS.includes(cell.plays) && <option value={cell.plays}>Note {cell.plays}</option>}
              {DRUMS.map((k) => (
                <option key={k} value={k}>
                  {DRUM_MIDI_MAP[k] ?? `Note ${k}`} ({k})
                </option>
              ))}
            </select>
          </label>
        )}
      </MidiCard>

      <AlertDialog open={confirming} onOpenChange={(isOpen) => !isOpen && setConfirming(false)}>
        <AlertDialogContent size="sm" data-testid="pad-board-discard">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your pad changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your pads go back to what they played when you opened the pad board.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            {/* The tinted destructive look is too faint on the popup (axe colour contrast). */}
            <AlertDialogAction onClick={discard}>Discard changes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </MidiDialog>
  );
}

/** What a pad of a pad bank plays: a sample (with its settings) or a drum of the kit. */
function PadSound({
  slot,
  onChange,
  onChooseSample,
  onClear,
}: {
  slot: PadSlot | undefined;
  onChange: (patch: Partial<PadSlot>) => void;
  onChooseSample: () => void;
  onClear: () => void;
}) {
  const slider = (
    label: string,
    key: keyof PadSlot,
    value: number,
    min: number,
    max: number,
    step: number,
    text: string,
  ) => (
    <div className="flex min-w-0 flex-col gap-1">
      {/* For the eyes only: the thumb already carries the same name and value. */}
      <div aria-hidden="true" className="flex flex-wrap justify-between gap-x-2 text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground tabular-nums">{text}</span>
      </div>
      <LabeledSlider
        label={label}
        valueText={text}
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={!slot}
        onValueChange={(v) => onChange({ [key]: v } as Partial<PadSlot>)}
      />
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={onChooseSample}>
          <FileAudioIcon data-icon="inline-start" />
          {slot?.sourceId ? "Change the sample…" : "Choose a sample…"}
        </Button>
        <select
          aria-label="Or a drum of the kit"
          className="h-8 rounded-md border bg-card px-2 text-sm"
          value={slot?.drum ?? ""}
          onChange={(e) =>
            e.target.value &&
            onChange({
              drum: Number(e.target.value),
              sourceId: undefined,
              name: DRUM_MIDI_MAP[Number(e.target.value)] ?? "Drum",
            })
          }
        >
          <option value="">Or a drum of the kit…</option>
          {DRUMS.map((k) => (
            <option key={k} value={k}>
              {DRUM_MIDI_MAP[k] ?? `Note ${k}`}
            </option>
          ))}
        </select>
        {slot && (
          <Button size="sm" variant="ghost" onClick={onClear}>
            <Trash2Icon data-icon="inline-start" /> Clear
          </Button>
        )}
        {slot && <span className="truncate text-sm font-medium">{slot.name}</span>}
      </div>
      {slot && (
        <>
          <ChoiceGroup<PadPlayback>
            label="Playback"
            value={slot.playback}
            options={[
              { value: "oneShot", label: "One shot" },
              { value: "gate", label: "While held" },
              { value: "loop", label: "Loop while held" },
            ]}
            onChange={(playback) => onChange({ playback })}
          />
          <div className="grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2">
            {slider(
              "Volume",
              "volume",
              slot.volume,
              0,
              1,
              0.01,
              `${Math.round(slot.volume * 100)} %`,
            )}
            {slider(
              "Pan",
              "pan",
              slot.pan,
              -1,
              1,
              0.01,
              slot.pan === 0 ? "Centre" : `${Math.round(slot.pan * 100)}`,
            )}
            {slider(
              "Tune",
              "semitones",
              slot.semitones,
              -24,
              24,
              1,
              `${slot.semitones > 0 ? "+" : ""}${slot.semitones} st`,
            )}
            {slider(
              "Velocity",
              "velDepth",
              slot.velDepth,
              0,
              1,
              0.01,
              `${Math.round(slot.velDepth * 100)} %`,
            )}
            {slider(
              "Choke group",
              "choke",
              slot.choke,
              0,
              16,
              1,
              slot.choke === 0 ? "None" : String(slot.choke),
            )}
            {slider("Voices", "voices", slot.voices, 1, 32, 1, String(slot.voices))}
            {slider(
              "Reverb send (bus 1)",
              "sendA",
              slot.sendA,
              0,
              1,
              0.01,
              `${Math.round(slot.sendA * 100)} %`,
            )}
            {slider(
              "Delay send (bus 2)",
              "sendB",
              slot.sendB,
              0,
              1,
              0.01,
              `${Math.round(slot.sendB * 100)} %`,
            )}
          </div>
        </>
      )}
    </div>
  );
}
