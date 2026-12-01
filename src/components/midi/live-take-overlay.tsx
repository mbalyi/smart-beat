import { MidiNotesPreview } from "@/components/midi/midi-clip-preview";
import {
  liveTakeStore,
  shownNotes,
  useLiveTake,
  type LiveTakeStore,
} from "@/components/midi/live-take";
import { noteBox, type View } from "@/lib/midi-editor/geometry";

/**
 * The take being recorded on a lane, drawn like a finished MIDI clip (the lane colour, its notes
 * as a small piano roll) from the take's start to the playhead, with a pulsing record outline and
 * a write head at its right edge. It only re-renders itself while the take grows.
 */
export function LiveTakeOverlay({
  laneId,
  color,
  toX,
  drums = false,
  compact = false,
  store = liveTakeStore,
}: {
  laneId: string;
  color: string;
  /** Timeline ms to px (the lane's own scale). */
  toX: (ms: number) => number;
  drums?: boolean;
  /** Short rows: no title line. */
  compact?: boolean;
  store?: LiveTakeStore;
}) {
  const take = useLiveTake(laneId, store);
  if (!take) return null;
  const left = toX(take.startMs);
  const width = toX(take.endMs) - left;
  if (width < 1) return null;
  const notes = shownNotes(take).map((n) => ({ ...n, startMs: n.startMs - take.startMs }));
  return (
    <div
      aria-hidden="true"
      data-testid="midi-live-take"
      data-lane-id={laneId}
      data-notes={notes.length}
      className="pointer-events-none absolute inset-y-1 z-20 overflow-hidden rounded-md border"
      style={{
        left,
        width,
        borderColor: color,
        // The finished clip's tint, on the page colour: it covers what the take records over.
        background: `linear-gradient(color-mix(in oklch, ${color} 22%, transparent), color-mix(in oklch, ${color} 22%, transparent)), var(--background)`,
      }}
    >
      <span className="absolute inset-0 animate-pulse rounded-md ring-2 ring-destructive/60 ring-inset motion-reduce:animate-none" />
      {!compact && (
        <span className="absolute top-0.5 left-1.5 z-10 flex max-w-full items-center gap-1 truncate text-[10px] leading-3 font-medium">
          <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
          Recording
        </span>
      )}
      <MidiNotesPreview
        notes={notes}
        lengthMs={take.endMs - take.startMs}
        color={color}
        drums={drums}
        testId="midi-live-notes"
      />
      <span className="absolute inset-y-0 right-0 w-0.5 bg-destructive" />
    </div>
  );
}

/**
 * The take being recorded, faint in the MIDI editor's note grid (timeline ms through the editor's
 * view): the notes land in their rows as they are played.
 */
export function LiveTakeNotes({
  laneId,
  view,
  color,
  store = liveTakeStore,
}: {
  laneId: string;
  view: View;
  color: string;
  store?: LiveTakeStore;
}) {
  const take = useLiveTake(laneId, store);
  if (!take) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="midi-live-editor-notes"
      className="pointer-events-none absolute inset-x-0 top-6 bottom-0 z-10"
    >
      {shownNotes(take).map((note) => {
        const box = noteBox(view, 0, note);
        if (!box) return null;
        return (
          <span
            key={note.id}
            className="absolute rounded-[3px] border border-dashed"
            style={{
              left: box.x,
              top: box.y + 1,
              width: box.w,
              height: box.h - 2,
              borderColor: color,
              backgroundColor: `color-mix(in oklch, ${color} 35%, transparent)`,
            }}
          />
        );
      })}
    </div>
  );
}
