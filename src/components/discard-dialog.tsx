import { useRef } from "react";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/**
 * Asks before a tab with unsaved changes (its score or its audio lanes) closes: save it, discard
 * the changes, or keep it open (#280). A small confirmation. Plain buttons (not
 * AlertDialogAction) so only the chosen handler runs and the `open` prop stays the single source
 * of truth.
 */
export function DiscardDialog({
  songName,
  open,
  onSave,
  onCancel,
  onDiscard,
}: {
  songName: string;
  open: boolean;
  /** Saves the tab (Save As when it has no file yet), then closes it. */
  onSave: () => void;
  onCancel: () => void;
  onDiscard: () => void;
}) {
  const saveRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={(isOpen) => !isOpen && onCancel()}>
      <AlertDialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          saveRef.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Save your changes to “{songName}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The tab has unsaved changes, audio tracks included. Save keeps them in the song file;
            Discard closes the tab without them.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={onDiscard}>
            Discard
          </Button>
          <Button ref={saveRef} onClick={onSave}>
            Save
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
