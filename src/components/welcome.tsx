import { CloudProviderLogo } from "@/components/cloud-provider-logos";
import {
  AudioLinesIcon,
  FileMusicIcon,
  FilePlusIcon,
  FolderOpenIcon,
  InfoIcon,
  KeyboardIcon,
  LayersIcon,
  CompassIcon,
  PackageOpenIcon,
  PencilRulerIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { BuiltWith } from "@/components/built-with";
import { CloudScores } from "@/components/cloud-scores";
import { CloudStems } from "@/components/cloud-stems";
import { FavouriteButton } from "@/components/favourite-button";
import { OptionalAddons } from "@/components/optional-addons";
import { isEnabled } from "@/lib/features";
import { SectionKicker } from "@/components/section-kicker";
import { ShareButton } from "@/components/share-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { recentEntries } from "@/components/stems/stem-recent";
import { StemRecentCard } from "@/components/stems/stem-songs";
import { useCloudFolder } from "@/components/stems/use-cloud-folder";
import { useStemSongs } from "@/components/stems/use-stem-songs";
import { FEATURES, type Feature } from "@/components/welcome-features";
import { tabFavourite, useFavourites } from "@/hooks/use-favourites";
import { cloudItemName, providerLabel, providerOf } from "@/lib/cloud-items";
import { tabShareTarget } from "@/lib/cloud-share";
import { scoreFileStamp, type Favourite, type RecentFile, type StemSong } from "@/lib/tauri";
import { baseName } from "@/lib/score/format";
import { cn } from "@/lib/utils";
import { useShare } from "@/providers/share-context";

/** The file name of a recent entry: a cloud item shows the name remembered when it was opened. */
function recentName(path: string): string {
  return providerOf(path) ? (cloudItemName(path) ?? "Cloud tab") : baseName(path);
}

/** The folder a path is in ("Songs" for `/Users/me/Songs/riff.gp5`), to tell equal names apart. */
function folderOf(path: string): string {
  const provider = providerOf(path);
  if (provider) return providerLabel(provider);
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2]! : "";
}

/** The hero buttons: taller, rounder, and a little lift on hover. */
const HERO_BUTTON =
  "h-12 rounded-[15px] px-[15px] text-base font-semibold transition-[background-color,border-color,transform] duration-150 hover:-translate-y-px motion-reduce:hover:translate-y-0 max-sm:h-[46px] max-sm:px-3 max-sm:text-sm";

export function Welcome({
  onOpenFile,
  onImportAudio,
  onSeparateStems,
  onOpenStemSong,
  onOpenStemBundle,
  onPracticeTogether,
  onEditTogether,
  onNewSong,
  onShowShortcuts,
  recent = [],
  onOpenRecent,
  onOpenCloud,
  onOpenCloudStem,
  onShowLicenses,
  onTakeTour,
  tour,
}: {
  onOpenFile: () => void;
  /** Import from Audio; left out while the `audio-2-tab` feature is off. */
  onImportAudio?: () => void;
  /** Stem separation; left out while the `stem-separation` feature is off. */
  onSeparateStems?: (button: HTMLElement) => void;
  /** Opens a song that was separated before; separated songs are left out of Recent without it. */
  onOpenStemSong?: (song: StemSong) => void;
  /** Open saved stems: asks for a `.sbstems` file and opens it; the button is left out without it. */
  onOpenStemBundle?: () => void;
  /** Practice together: start a session on a tab or join one; the button is left out without it. */
  onPracticeTogether?: () => void;
  /** Edit together (#281): the same, for writing a tab together; left out without it. */
  onEditTogether?: () => void;
  onNewSong: () => void;
  onShowShortcuts: () => void;
  /** Recently used songs with their times, most recent first (#275). */
  recent?: readonly RecentFile[];
  onOpenRecent?: (path: string) => void;
  /** Opens a tab from the linked cloud folder; the Cloud section is left out without it. */
  onOpenCloud?: (path: string) => void;
  /** Opens a saved `.sbstems` file of the linked cloud folder; its section is left out without it. */
  onOpenCloudStem?: (path: string) => void;
  /** "View open-source notices": opens Help › Open-Source Licenses. */
  onShowLicenses?: () => void;
  /** Starts the guided tour (also Help › Take the Tour). */
  onTakeTour?: () => void;
  /** A first launch: offered the guided tour, once (#84). */
  tour?: { onStart: () => void; onSkip: () => void };
}) {
  const stems = useStemSongs(onOpenStemSong !== undefined);
  // A song saved inside the cloud folder is marked on its card.
  const cloudFolder = useCloudFolder(onOpenStemSong !== undefined);
  // Separated songs and recent songs share one grid (see `recentEntries` for the order).
  const entries = recentEntries(onOpenRecent ? recent : [], stems.songs);
  const favourites = useFavourites();
  // Tabs need a way to open them, separated songs the stem library.
  // A starred separated song waits for the library list: before it is read (or when it can't
  // be), a song missing from it is not known to be gone (#279).
  const starred = favourites.items.filter((item) =>
    item.kind === "tab" ? onOpenRecent !== undefined : onOpenStemSong !== undefined && stems.loaded,
  );
  const missingTabs = useMissingFiles(starred);
  return (
    <div className="mx-auto flex w-full max-w-[1536px] flex-col gap-14 px-4 pt-4 pb-10 sm:px-6 sm:pt-6 sm:pb-14 lg:px-8 lg:pt-8">
      {/* The space above the title equals the page's side padding (the container's padding). */}
      <section aria-labelledby="welcome-title" className="flex flex-col">
        <h1
          id="welcome-title"
          className="mb-4 max-w-[1120px] font-heading text-[clamp(40px,6vw,68px)] leading-[1.04] font-bold tracking-[-0.06em] text-balance max-sm:text-[clamp(40px,10vw,58px)]"
        >
          Practice, create and break the era
        </h1>
        <p className="max-w-[900px] text-[18px] leading-[1.55] text-pretty text-muted-foreground sm:text-[clamp(18px,2.1vw,27px)]">
          Smart Beat is a free tablature editor for musicians and learners on macOS, Windows and
          Linux. Record your ideas, get the band together with in-person and online jamming, and
          practice with optional, self-hosted AI tools too.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-2.5 sm:mt-8 sm:gap-3">
          <Button size="lg" className={HERO_BUTTON} onClick={onNewSong}>
            <FilePlusIcon data-icon="inline-start" />
            New tab
          </Button>
          <Button
            size="lg"
            variant="outline"
            className={HERO_BUTTON}
            onClick={onOpenFile}
            data-tour="open-file"
          >
            <FolderOpenIcon data-icon="inline-start" />
            Open a tab
          </Button>
          {onSeparateStems && (
            <Button
              size="lg"
              className={HERO_BUTTON}
              onClick={(event) => onSeparateStems(event.currentTarget)}
            >
              <LayersIcon data-icon="inline-start" />
              Stem separation
            </Button>
          )}
          {onOpenStemBundle && (
            <Button size="lg" variant="outline" className={HERO_BUTTON} onClick={onOpenStemBundle}>
              <PackageOpenIcon data-icon="inline-start" />
              Open saved stems
            </Button>
          )}
          {onPracticeTogether && (
            <Button
              size="lg"
              variant="outline"
              className={HERO_BUTTON}
              onClick={onPracticeTogether}
              data-testid="welcome-practice-together"
            >
              <UsersIcon data-icon="inline-start" />
              Practice together
            </Button>
          )}
          {onEditTogether && (
            <Button
              size="lg"
              variant="outline"
              className={HERO_BUTTON}
              onClick={onEditTogether}
              data-testid="welcome-edit-together"
            >
              <PencilRulerIcon data-icon="inline-start" />
              Edit together
            </Button>
          )}
          {onImportAudio && (
            <Button size="lg" variant="outline" className={HERO_BUTTON} onClick={onImportAudio}>
              <AudioLinesIcon data-icon="inline-start" />
              Import from Audio
            </Button>
          )}
          <Button size="lg" variant="outline" className={HERO_BUTTON} onClick={onShowShortcuts}>
            <KeyboardIcon data-icon="inline-start" />
            Keyboard shortcuts
          </Button>
          {onTakeTour && (
            <Button size="lg" variant="outline" className={HERO_BUTTON} onClick={onTakeTour}>
              <CompassIcon data-icon="inline-start" />
              Take a tour
            </Button>
          )}
        </div>
        {tour && (
          <section
            aria-labelledby="tour-offer-title"
            className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-foreground/10 bg-card p-4 sm:mt-8"
          >
            <div className="min-w-0">
              <h2 id="tour-offer-title" className="text-lg font-bold">
                New here? Take a quick tour
              </h2>
              <p className="text-sm text-muted-foreground">
                Two minutes with a demo song: play it, slow it down, loop a part. You can replay it
                from Help › Take the Tour.
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={tour.onSkip}>
                Skip for now
              </Button>
              <Button onClick={tour.onStart}>Take a quick tour</Button>
            </div>
          </section>
        )}
        <p className="mt-5 max-w-[1260px] text-[13px] leading-relaxed text-muted-foreground sm:mt-6 sm:text-sm">
          Opens Guitar Pro 3–8 files (.gp3, .gp4, .gp5, .gpx, .gp), MusicXML (.musicxml, .mxl),
          MIDI, MuseScore (.mscx, .mscz), alphaTex (.atex), Capella (.capx) and text tab (.txt)
          files. You can also drop a file anywhere in this window.
        </p>
      </section>

      {starred.length > 0 && (
        <section aria-labelledby="favourites-title" className="flex flex-col gap-3">
          <SectionKicker as="h2" id="favourites-title">
            Favourites
          </SectionKicker>
          <ul className="grid gap-3 sm:grid-cols-2">
            {starred.map((item, index) => {
              if (item.kind === "tab") {
                return (
                  <li key={`tab:${item.path}`} className="relative min-w-0">
                    {missingTabs.has(item.path) ? (
                      <MissingCard
                        item={item}
                        name={recentName(item.path)}
                        onRemove={() => void favourites.set(item, false)}
                      />
                    ) : (
                      <TabCard
                        path={item.path}
                        index={index}
                        onOpen={(path) => onOpenRecent?.(path)}
                      />
                    )}
                  </li>
                );
              }
              const song = stems.songs.find((s) => s.id === item.id);
              return (
                <li key={`stem:${item.id}`} className="min-w-0">
                  {song ? (
                    <StemRecentCard
                      song={song}
                      index={index}
                      onOpen={(opened) => onOpenStemSong?.(opened)}
                      onDelete={stems.remove}
                      cloudFolder={cloudFolder}
                    />
                  ) : (
                    <MissingCard
                      item={item}
                      name="Separated song"
                      onRemove={() => void favourites.set(item, false)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {entries.length > 0 && (
        <section aria-labelledby="recent-title" className="flex flex-col gap-3">
          <SectionKicker as="h2" id="recent-title">
            Recent songs
          </SectionKicker>
          <ul className="grid gap-3 sm:grid-cols-2">
            {entries.map((entry, index) =>
              entry.kind === "stem" ? (
                <li key={`stem:${entry.song.id}`} className="min-w-0">
                  <StemRecentCard
                    song={entry.song}
                    index={index}
                    onOpen={(song) => onOpenStemSong?.(song)}
                    onDelete={stems.remove}
                    cloudFolder={cloudFolder}
                  />
                </li>
              ) : (
                <li key={entry.path} className="relative min-w-0">
                  <TabCard
                    path={entry.path}
                    index={index}
                    onOpen={(path) => onOpenRecent?.(path)}
                  />
                </li>
              ),
            )}
          </ul>
          {stems.error && (
            <p role="alert" className="text-sm text-destructive">
              {stems.error}
            </p>
          )}
        </section>
      )}

      {onOpenCloud && <CloudScores onOpen={onOpenCloud} />}
      {onOpenCloudStem && <CloudStems onOpen={onOpenCloudStem} />}

      <section aria-labelledby="roadmap-title" className="flex flex-col gap-5">
        <div className="flex items-end justify-between gap-4">
          <div>
            <div className="mb-2">
              <SectionKicker>Made for the way you play</SectionKicker>
            </div>
            <h2
              id="roadmap-title"
              className="font-heading text-[clamp(26px,3vw,32px)] leading-tight font-bold tracking-tight"
            >
              Features
            </h2>
          </div>
          <span
            aria-hidden="true"
            className="grid size-[42px] shrink-0 place-items-center rounded-[13px] border text-brand"
          >
            <AudioLinesIcon className="size-[21px]" />
          </span>
        </div>
        <ul className="grid gap-[18px] md:grid-cols-2 lg:grid-cols-12">
          {FEATURES.map((feature, index) => (
            <li
              key={feature.title}
              // Four cards in each of the first two rows, three (wider) in the last.
              className={cn("min-w-0", index < 8 ? "lg:col-span-3" : "lg:col-span-4")}
            >
              <FeatureCard feature={feature} />
            </li>
          ))}
        </ul>
      </section>

      <BuiltWith onShowLicenses={onShowLicenses} />
      {isEnabled("audio-2-tab") || isEnabled("muscriptor-record") ? <OptionalAddons /> : null}
    </div>
  );
}

/**
 * The local tabs among `items` whose file is gone (a cloud tab is never reported: it is only
 * known missing once opening it fails). Checked when the list changes.
 */
function useMissingFiles(items: readonly Favourite[]): ReadonlySet<string> {
  const paths = items
    .flatMap((item) => (item.kind === "tab" && !providerOf(item.path) ? [item.path] : []))
    .join("\n");
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!paths) return;
    let alive = true;
    void Promise.all(
      paths.split("\n").map((path) =>
        scoreFileStamp(path).then(
          (stamp) => (stamp === null ? path : null),
          () => null, // unreadable is not gone
        ),
      ),
    ).then((gone) => {
      if (alive) setMissing(new Set(gone.filter((path) => path !== null)));
    });
    return () => {
      alive = false;
    };
  }, [paths]);
  return missing;
}

/**
 * A tab card of the Recent and Favourites grids: opens the song; the star and the share icon sit
 * beside it. `index` is its place in the grid, which sets the hover colour.
 */
function TabCard({
  path,
  index,
  onOpen,
}: {
  path: string;
  index: number;
  onOpen: (path: string) => void;
}) {
  const provider = providerOf(path);
  const share = useShare();
  return (
    <>
      <button
        type="button"
        className={cn(
          share ? "pr-24" : "pr-14",
          "group flex min-h-[76px] w-full min-w-0 items-center gap-3.5 overflow-hidden rounded-2xl border bg-card py-3 pl-4 text-left transition-[border-color,background-color,transform] duration-150 outline-none hover:-translate-y-0.5 hover:bg-muted focus-visible:-translate-y-0.5 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none motion-reduce:hover:translate-y-0",
          index % 2 === 0
            ? "hover:border-brand-yellow/60 focus-visible:border-brand-yellow/60"
            : "hover:border-brand/60 focus-visible:border-brand/60",
        )}
        onClick={() => onOpen(path)}
        title={provider ? recentName(path) : path}
      >
        <FileMusicIcon
          className={cn(
            "size-[22px] shrink-0",
            index % 2 === 0 ? "text-brand-yellow" : "text-brand",
          )}
          aria-hidden="true"
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-[17px] font-bold">{recentName(path)}</span>
          <span className="flex items-center gap-1.5 truncate text-sm text-muted-foreground">
            {provider && (
              <CloudProviderLogo provider={provider} className="h-3.5 w-auto max-w-5 shrink-0" />
            )}
            <span className="truncate">{folderOf(path)}</span>
          </span>
        </span>
      </button>
      {/* Siblings of the card's button (a button can't hold a button), over its right end. */}
      <FavouriteButton
        item={tabFavourite(path)}
        name={recentName(path)}
        className={cn("absolute top-1/2 -translate-y-1/2", share ? "right-12" : "right-2")}
      />
      <ShareButton
        target={tabShareTarget(path, recentName(path))}
        className="absolute top-1/2 right-2 -translate-y-1/2"
      />
    </>
  );
}

/** A favourite whose file (or separated song) is gone: it can only be taken out of the list. */
function MissingCard({
  item,
  name,
  onRemove,
}: {
  item: Favourite;
  name: string;
  onRemove: () => void;
}) {
  return (
    <div
      className="flex min-h-[76px] min-w-0 items-center gap-3.5 rounded-2xl border border-dashed bg-card py-3 pr-2 pl-4"
      data-testid="missing-favourite"
    >
      <FileMusicIcon className="size-[22px] shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[17px] font-bold">{name}</span>
        <span className="truncate text-sm text-muted-foreground">
          {item.kind === "tab" ? "The file is missing" : "No longer in the stem library"}
        </span>
      </span>
      <Button
        variant="outline"
        size="sm"
        aria-label={`Remove ${name} from Favourites`}
        onClick={onRemove}
      >
        Remove
      </Button>
    </div>
  );
}

/** The badge colours of each status. */
const STATUS_BADGE: Record<Feature["status"], string> = {
  available:
    "border-green-600/60 bg-green-600/10 text-green-800 dark:border-green-500/60 dark:bg-green-500/10 dark:text-green-400",
  beta: "border-brand/60 bg-brand/10 text-brand dark:text-[#e29bff]",
  soon: "border-brand/60 bg-brand/10 text-brand dark:text-[#e29bff]",
};

/**
 * One feature on the welcome screen. A feature with limits shows them in a popup when the card
 * is hovered or its "Limits" button has focus; screen readers get the same list from the button.
 */
function FeatureCard({ feature }: { feature: Feature }) {
  const limitsId = useId();
  // The popup opens from the "Limits" button (hover or focus), and also while the card is hovered.
  const [open, setOpen] = useState(false);
  const [cardHovered, setCardHovered] = useState(false);
  const limits = feature.limits;
  const limitsButton = limits && (
    <button
      type="button"
      aria-describedby={limitsId}
      className="inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <InfoIcon className="size-4" aria-hidden="true" />
      Limits
    </button>
  );
  const card = (
    <article
      onPointerEnter={limits ? () => setCardHovered(true) : undefined}
      onPointerLeave={limits ? () => setCardHovered(false) : undefined}
      className="flex h-full flex-col gap-4 rounded-[19px] border border-foreground/10 bg-card p-4"
    >
      <h3 className="sr-only">{feature.title}</h3>
      <img
        src={feature.image}
        alt={feature.title}
        loading="lazy"
        draggable={false}
        className="aspect-[558/447] w-full object-contain"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant="outline"
          className={cn("w-fit rounded-full px-3 py-0.5", STATUS_BADGE[feature.status])}
        >
          {feature.badge}
        </Badge>
        {limitsButton && <HoverCardTrigger asChild>{limitsButton}</HoverCardTrigger>}
      </div>
      <div className="text-[15px] leading-relaxed text-muted-foreground">
        <p>{feature.description}</p>
        {feature.items && (
          <ul className="mt-1 list-disc pl-5">
            {feature.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </div>
      {limits && (
        <ul id={limitsId} className="sr-only">
          {limits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      )}
    </article>
  );
  if (!limits) return card;
  return (
    <HoverCard open={open || cardHovered} onOpenChange={setOpen}>
      {card}
      {/* The button describes itself with the same list: the popup is for the eyes only. */}
      <HoverCardContent
        aria-hidden="true"
        side="bottom"
        align="start"
        collisionPadding={16}
        className="w-[min(34rem,calc(100vw-2rem))]"
      >
        <strong className="mb-1.5 block text-[15px]">{feature.title}: what to expect</strong>
        <ul className="list-disc pl-5 text-[13px] leading-normal text-muted-foreground">
          {limits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      </HoverCardContent>
    </HoverCard>
  );
}
