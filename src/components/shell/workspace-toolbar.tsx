import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  FolderOpenIcon,
  KeyboardMusicIcon,
  PanelRightIcon,
  PencilIcon,
  Redo2Icon,
  ScanEyeIcon,
  SlidersHorizontalIcon,
  Undo2Icon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";

import { FavouriteButton } from "@/components/favourite-button";
import { LcdDisplay } from "@/components/shell/lcd-display";
import { TransportButtons } from "@/components/shell/transport-buttons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EDIT_PRESSED } from "@/components/ui/mixer-toggle-styles";
import { ControlTip } from "@/components/ui/tip";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { tabFavourite } from "@/hooks/use-favourites";
import type { Layout, PlaybackPosition } from "@/lib/score/player";
import { cn } from "@/lib/utils";
import { ZOOM_STEPS } from "@/lib/score/zoom";
import type { NotationView, ScoreSummary, TrackView } from "@/lib/score/score";

const NOTATIONS: { value: NotationView; label: string; needsTab: boolean }[] = [
  { value: "score-tab", label: "Score + tab", needsTab: true },
  { value: "score", label: "Score", needsTab: false },
  { value: "tab", label: "Tab", needsTab: true },
];

const LAYOUTS: { value: Layout; label: string }[] = [
  { value: "page", label: "Page" },
  { value: "horizontal", label: "Continuous" },
];

const isNotation = (value: string): value is NotationView =>
  NOTATIONS.some((n) => n.value === value);
const isLayout = (value: string): value is Layout => LAYOUTS.some((l) => l.value === value);

/**
 * The top of an open song: file actions, undo and redo, the transport with
 * the LCD display, view options (notation, layout, zoom), practice tools and
 * the switches for the edit mode, the fretboard, the inspector and the mixer.
 */
export function WorkspaceToolbar({
  title,
  summary,
  trackIndex,
  onTrackChange,
  view,
  onViewChange,
  layout,
  onLayoutChange,
  pageLayoutLocked,
  zoom,
  onZoomChange,
  onOpen,
  actions,
  favourite,
  record,
  together,
  editing,
  onToggleEditing,
  edited,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  ready,
  playing,
  position,
  bar,
  barCount,
  onPlayPause,
  playLocked,
  onStop,
  onSeekBar,
  onTempo,
  tempo,
  practice,
  practiceMix,
  instrumentView,
  instrumentLabel,
  onToggleInstrumentView,
  inspectorOpen,
  onToggleInspector,
  mixerOpen,
  onToggleMixer,
  practiceView,
  onTogglePracticeView,
  headerSlot,
  active = true,
}: {
  /** The song's title, the page's main heading. */
  title: string;
  summary: ScoreSummary;
  trackIndex: number;
  onTrackChange: (index: number) => void;
  view: TrackView;
  onViewChange: (view: TrackView) => void;
  layout: Layout;
  onLayoutChange: (layout: Layout) => void;
  /** Why the page layout cannot be chosen now (undefined: it can). */
  pageLayoutLocked?: string;
  /** Percent. */
  zoom: number;
  onZoomChange: (percent: number) => void;
  onOpen: () => void;
  /** File and tools menus. */
  actions?: ReactNode;
  /** The saved song's file, for its star (#279); left out for a song that is not saved. */
  favourite?: { path: string; name: string };
  /** The Record to Tab button, after the undo and redo buttons and the "Edited" badge. */
  record?: ReactNode;
  /** Practice together: the sync-quality chip beside the Record button (#158). */
  together?: ReactNode;
  editing: boolean;
  onToggleEditing: () => void;
  /** The song was changed since it was opened. */
  edited: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  onUndo: () => void;
  onRedo: () => void;
  ready: boolean;
  playing: boolean;
  position: PlaybackPosition;
  bar: number;
  barCount: number;
  onPlayPause: () => void;
  /** Why Play and Pause cannot be used now (Edit together's group playback runs, #281). */
  playLocked?: string;
  onStop: () => void;
  onSeekBar: (barIndex: number) => void;
  /** Opens the tempo dialog. */
  onTempo?: () => void;
  /** The song's tempo here and the practice speed, for the display (#83). */
  tempo?: { songBpm: number; speed: number };
  /** Practice tools (loop, speed, metronome…). */
  practice?: ReactNode;
  /** The practice mix control, after the practice tools (#83). */
  practiceMix?: ReactNode;
  instrumentView: boolean;
  /** "Fretboard", "Keyboard" or "Drum pads", for the shown track. */
  instrumentLabel: string;
  onToggleInstrumentView: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  mixerOpen: boolean;
  onToggleMixer: () => void;
  /** Practice View is on (#83): only the score and these controls. */
  practiceView: boolean;
  onTogglePracticeView: () => void;
  /** Where the main controls go: the app header's centre. Without it they sit above the view options. */
  headerSlot?: HTMLElement | null;
  /** The song is shown (hidden songs leave the header to the shown one). */
  active?: boolean;
}) {
  const hasTab = summary.tracks[trackIndex]?.canShowTab ?? false;
  const zoomIndex = Math.max(0, ZOOM_STEPS.indexOf(zoom as (typeof ZOOM_STEPS)[number]));

  const inHeader = headerSlot !== null && headerSlot !== undefined && active;
  const mainControls = (
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
      <div className="flex items-center gap-1 2xl:gap-1.5">
        <Button variant="outline" size="sm" onClick={onOpen} title="Open">
          <FolderOpenIcon data-icon="inline-start" />
          <span className="max-2xl:sr-only">Open</span>
        </Button>
        {actions}
        <div className="relative flex items-center gap-1 2xl:gap-1.5">
          <div className="flex gap-1" role="group" aria-label="History" data-tour="history">
            <Button
              variant="outline"
              size="icon-sm"
              onClick={onUndo}
              disabled={!undoLabel}
              aria-label={undoLabel ? `Undo ${undoLabel}` : "Undo"}
              title={undoLabel ? `Undo ${undoLabel}` : "Nothing to undo"}
            >
              <Undo2Icon />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={onRedo}
              disabled={!redoLabel}
              aria-label={redoLabel ? `Redo ${redoLabel}` : "Redo"}
              title={redoLabel ? `Redo ${redoLabel}` : "Nothing to redo"}
            >
              <Redo2Icon />
            </Button>
          </div>
          {edited && (
            <Badge
              variant="secondary"
              data-testid="edited-badge"
              className="shrink-0 max-2xl:pointer-events-none max-2xl:absolute max-2xl:-top-1.5 max-2xl:-right-1.5 max-2xl:z-10 max-2xl:size-3.5 max-2xl:px-0 max-2xl:ring-2 max-2xl:ring-card"
            >
              {/* Narrower than 2xl a dot on the corner of Undo and Redo says it (the tab's own dot
                says the same). It takes no room in the row: the first edit makes it appear, and
                that must not wrap the toolbar onto a second row and push the score down. */}
              <span className="max-2xl:sr-only">Edited</span>
              <span aria-hidden="true" className="size-1.5 rounded-full bg-current 2xl:hidden" />
            </Badge>
          )}
        </div>
        {record}
        {together}
      </div>

      <div
        className="flex flex-wrap items-center justify-center gap-2"
        role="group"
        aria-label="Transport"
      >
        <TransportButtons
          ready={ready}
          playing={playing}
          labels={{
            first: "First bar",
            previous: "Previous bar",
            next: "Next bar",
            last: "Last bar",
          }}
          playTitle={{ play: "Play (Space)", pause: "Pause (Space)" }}
          onFirst={() => onSeekBar(0)}
          onPrevious={() => onSeekBar(Math.max(0, bar - 1))}
          onPlayPause={onPlayPause}
          playLocked={playLocked}
          onStop={onStop}
          onNext={() => onSeekBar(Math.min(barCount - 1, bar + 1))}
          onLast={() => onSeekBar(barCount - 1)}
        />
        {/* In the smallest windows the header has no room: the View menu and ⇧⌘P remain. */}
        <div className="flex items-center gap-1.5 max-sm:hidden">
          <Toggle
            variant="outline"
            size="sm"
            pressed={practiceView}
            onPressedChange={onTogglePracticeView}
            aria-label="Practice View"
            data-tour="practice-view"
            title="Practice View: just the score and the playback controls, your track in focus"
          >
            <ScanEyeIcon data-icon="inline-start" />
            <span className="max-2xl:sr-only">Practice View</span>
          </Toggle>
        </div>
        <LcdDisplay
          tracks={summary.tracks}
          trackIndex={trackIndex}
          onTrackChange={onTrackChange}
          position={position}
          bar={bar}
          barCount={barCount}
          ready={ready}
          onSeekBar={onSeekBar}
          onTempo={onTempo}
          tempo={tempo}
        />
      </div>

      <div className="ml-auto flex items-center gap-1.5">
        <Toggle
          variant="outline"
          size="sm"
          pressed={editing}
          onPressedChange={onToggleEditing}
          data-tour="edit"
          title="Edit mode: write notes with the keyboard and mouse"
          className={EDIT_PRESSED}
        >
          <PencilIcon data-icon="inline-start" />
          Edit
        </Toggle>
        <Toggle
          variant="outline"
          size="sm"
          pressed={instrumentView}
          onPressedChange={onToggleInstrumentView}
          data-tour="instrument"
        >
          <KeyboardMusicIcon data-icon="inline-start" />
          <span className="max-2xl:sr-only">{instrumentLabel}</span>
        </Toggle>
        <Toggle
          variant="outline"
          size="sm"
          pressed={mixerOpen}
          onPressedChange={onToggleMixer}
          aria-label="Mixer"
          title="Show or hide the track list and mixer"
        >
          <SlidersHorizontalIcon data-icon="inline-start" />
          <span className="max-2xl:sr-only">Mixer</span>
        </Toggle>
        <Toggle
          variant="outline"
          size="sm"
          pressed={inspectorOpen}
          onPressedChange={onToggleInspector}
          aria-label="Inspector"
          title="Show or hide the inspector"
        >
          <PanelRightIcon data-icon="inline-start" />
          <span className="max-2xl:sr-only">Inspector</span>
        </Toggle>
      </div>
    </div>
  );

  return (
    <>
      {inHeader && createPortal(mainControls, headerSlot)}
      <header className="sticky top-0 z-30 flex shrink-0 flex-col gap-2 border-b bg-card px-3 py-2">
        <h1 className="sr-only">{title}</h1>
        {!inHeader && mainControls}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="Notation"
            value={view.notation}
            onValueChange={(value) =>
              isNotation(value) && onViewChange({ ...view, notation: value })
            }
          >
            {NOTATIONS.map((n) => (
              <ToggleGroupItem key={n.value} value={n.value} disabled={n.needsTab && !hasTab}>
                {n.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          <Toggle
            variant="outline"
            size="sm"
            pressed={view.rhythm}
            disabled={!hasTab || view.notation === "score"}
            onPressedChange={(rhythm) => onViewChange({ ...view, rhythm })}
          >
            Rhythm on tab
          </Toggle>

          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="Layout"
            data-tour="layout"
            value={layout}
            onValueChange={(value) => isLayout(value) && onLayoutChange(value)}
          >
            {LAYOUTS.map((l) => {
              const locked = l.value === "page" && !!pageLayoutLocked;
              const item = (
                <ToggleGroupItem
                  key={l.value}
                  value={l.value}
                  disabled={locked}
                  // Wrapped for its tooltip, the item is its own last child: keep the joined edge.
                  className={cn(
                    locked &&
                      "group-data-horizontal/toggle-group:data-[spacing=0]:last:rounded-r-none",
                  )}
                >
                  {l.label}
                </ToggleGroupItem>
              );
              return locked ? (
                <ControlTip key={l.value} label={pageLayoutLocked} disabled>
                  {item}
                </ControlTip>
              ) : (
                item
              );
            })}
          </ToggleGroup>

          <div role="group" aria-label="Zoom" className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Zoom out"
              title="Zoom out"
              disabled={zoomIndex === 0}
              onClick={() => onZoomChange(ZOOM_STEPS[zoomIndex - 1]!)}
            >
              <ZoomOutIcon />
            </Button>
            <span aria-live="polite" className="w-11 text-center text-sm tabular-nums">
              {ZOOM_STEPS[zoomIndex]}%
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Zoom in"
              title="Zoom in"
              disabled={zoomIndex === ZOOM_STEPS.length - 1}
              onClick={() => onZoomChange(ZOOM_STEPS[zoomIndex + 1]!)}
            >
              <ZoomInIcon />
            </Button>
          </div>

          {practice}
          {/* The practice mix (#83); no room for it in the smallest windows. */}
          {practiceMix && <div className="max-sm:hidden">{practiceMix}</div>}
          {/* The song's star (#279), at the end of this row: in the header's row it made the first
              edit's "Edited" badge wrap the controls onto a second line at 1280 px. Below sm it
              would add a row of its own; File › Add to Favourites remains there. */}
          {favourite && (
            <FavouriteButton
              item={tabFavourite(favourite.path)}
              name={favourite.name}
              size="icon-sm"
              variant="outline"
              className="ml-auto max-sm:hidden"
            />
          )}
        </div>
      </header>
    </>
  );
}
