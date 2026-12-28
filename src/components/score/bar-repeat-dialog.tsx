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

/**
 * Asks before a bar repeat sign replaces notes (#272): the bars it goes on lose their music,
 * which undo brings back.
 */
export function BarRepeatDialog({
  bars,
  onCancel,
  onReplace,
  onCloseAutoFocus,
}: {
  /** The sign asked about (1 or 2 bars), or null when the dialog is closed. */
  bars: 1 | 2 | null;
  onCancel: () => void;
  onReplace: (bars: 1 | 2) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const two = bars === 2;
  return (
    <AlertDialog open={bars !== null} onOpenChange={(isOpen) => !isOpen && onCancel()}>
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Replace the notes with {two ? "a two-bar repeat" : "a bar repeat"}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {two
              ? "These two bars will repeat the two bars before them. Their notes are removed."
              : "This bar will repeat the bar before it. Its notes are removed."}{" "}
            Undo brings them back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep the notes</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => bars && onReplace(bars)}>
            Replace notes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
