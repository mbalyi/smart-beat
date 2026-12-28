import { FileMusicIcon, SaveIcon, Trash2Icon } from "lucide-react";

import hero from "@/assets/unsaved-changes/hero.webp";
import logo from "@/assets/unsaved-changes/logo.webp";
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
import { cn } from "@/lib/utils";

/** A tab with unsaved changes, as the quit dialog lists it. */
export interface UnsavedTab {
  id: number;
  name: string;
}

/**
 * Asks what happens to the tabs with unsaved changes before Smart Beat quits (#280): save or
 * discard each one, all of them at once, or stay. Settling the last tab quits; a save that is
 * cancelled (Save As closed without a file) keeps the app open.
 */
export function QuitDialog({
  open,
  tabs,
  onSave,
  onDiscard,
  onSaveAll,
  onDiscardAll,
  onCancel,
}: {
  open: boolean;
  /** The tabs with unsaved changes, in tab order. */
  tabs: readonly UnsavedTab[];
  onSave: (id: number) => void;
  onDiscard: (id: number) => void;
  onSaveAll: () => void;
  onDiscardAll: () => void;
  onCancel: () => void;
}) {
  const many = tabs.length > 1;
  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onCancel()}>
      <DialogContent
        size="xl"
        data-testid="quit-dialog"
        className={cn(DIALOG_NEON, "h-[min(36rem,calc(100dvh-2rem))] sm:max-w-3xl")}
      >
        <div className="relative isolate flex min-h-0 flex-1 flex-col">
          <DialogArt
            name="unsaved-changes"
            hero={{ src: hero, place: "right-4 bottom-14 w-[34%]" }}
          />
          <DialogHeader className="gap-2 px-6 pt-3 md:px-9">
            <DialogLogo
              src={logo}
              testId="unsaved-changes-logo"
              className="h-[96px] md:h-[110px]"
            />
            <DialogTitle className="sr-only">Unsaved changes</DialogTitle>
            <DialogDescription className="text-sm md:pr-[38%] md:text-base">
              {many
                ? `${tabs.length} tabs have changes that are not saved yet, audio tracks included.`
                : "This tab has changes that are not saved yet, audio tracks included."}{" "}
              Save them before Smart Beat quits, or discard them.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="gap-3 px-6 pb-4 md:px-9 md:pr-[38%]">
            <ul aria-label="Tabs with unsaved changes" className="flex flex-col gap-2">
              {tabs.map((tab) => (
                <li
                  key={tab.id}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3"
                >
                  <FileMusicIcon aria-hidden="true" className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={tab.name}>
                    {tab.name}
                  </span>
                  <span className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-9 bg-card"
                      aria-label={`Discard the changes to “${tab.name}”`}
                      onClick={() => onDiscard(tab.id)}
                    >
                      <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                      Discard
                    </Button>
                    <Button
                      size="sm"
                      className="h-9"
                      aria-label={`Save “${tab.name}”`}
                      onClick={() => onSave(tab.id)}
                    >
                      <SaveIcon data-icon="inline-start" aria-hidden="true" />
                      Save
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </DialogBody>
          <DialogFooter className="mt-0 flex-row flex-wrap justify-between gap-2 border-t-0 bg-transparent px-6 pt-2 pb-5 max-sm:bg-popover/95 md:px-9">
            <Button variant="outline" size="lg" className="min-w-28 bg-card" onClick={onCancel}>
              Cancel
            </Button>
            <span className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="lg"
                className="min-w-28 bg-card"
                onClick={onDiscardAll}
              >
                {many ? "Discard all" : "Discard"}
              </Button>
              <Button
                size="lg"
                className="min-w-40 shadow-[0_0_18px_color-mix(in_oklab,var(--primary)_60%,transparent)] sm:min-w-52"
                onClick={onSaveAll}
              >
                <SaveIcon data-icon="inline-start" aria-hidden="true" />
                {many ? "Save all" : "Save"}
              </Button>
            </span>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
