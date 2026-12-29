import { createContext, useContext, type ReactNode } from "react";

import { DIALOG_NEON, DialogArt, DialogStepper } from "@/components/ai/dialog-art";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import hero from "@/assets/features/practice-together.png";
import logo from "@/assets/practice-together/logo.webp";
import cowriteHero from "@/assets/edit-together/hero.webp";
import cowriteLogo from "@/assets/edit-together/logo.webp";
import type { TogetherKind } from "@/lib/practice-together/protocol";

/** What each kind of session looks like and says (#281). */
const LOOKS: Record<
  TogetherKind,
  { title: string; logo: string; hero: string; heroName: string; description: string }
> = {
  practice: {
    title: "Practice together",
    logo,
    hero,
    heroName: "practice-together",
    description:
      "Play the same tab with someone else, in time. Each of you hears your own sound; the host starts and stops for everyone.",
  },
  cowrite: {
    title: "Edit together",
    logo: cowriteLogo,
    hero: cowriteHero,
    heroName: "edit-together",
    description:
      "Write the same tab with someone else. Everyone can edit and listens on their own, and anyone can start a Play together for all of you.",
  },
};

/** The kind of session the frame shows, for the hero picture of its content. */
const KindContext = createContext<TogetherKind>("practice");

/** The frame of the dialogs: the neon ring and a height that stays put between steps. */
const FRAME = `${DIALOG_NEON} h-[min(46rem,calc(100dvh-2rem))] sm:max-w-3xl`;

/**
 * The window of Practice together, shared by the dialog of an open tab and the one of the start
 * screen: the neon frame, the logo, the description above the stepper, and the graffiti. The
 * title is the logo; screen readers get it as text.
 */
export function TogetherFrame({
  open,
  onOpenChange,
  steps,
  step,
  testId,
  mode = "practice",
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  steps: readonly string[];
  step: number;
  testId: string;
  /** Practice together, or Edit together (#281): the logo, the hero, the title and the words. */
  mode?: TogetherKind;
  children: ReactNode;
}) {
  const look = LOOKS[mode];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className={FRAME} data-testid={testId} data-mode={mode}>
        <div className="relative isolate flex min-h-0 flex-1 flex-col">
          <DialogArt name="practice-together" />
          <DialogHeader className="gap-2 px-6 pt-3 md:px-9">
            <DialogTitle className="flex items-center">
              <img
                src={look.logo}
                alt=""
                aria-hidden="true"
                data-testid="together-logo"
                className="-mt-3 -ml-5 h-[84px] w-auto max-w-[80%] object-contain"
              />
              <span className="sr-only">{look.title}</span>
            </DialogTitle>
            <DialogDescription className="mb-2 text-base">{look.description}</DialogDescription>
            <DialogStepper labels={steps} current={step} />
          </DialogHeader>
          <KindContext.Provider value={mode}>{open && children}</KindContext.Provider>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The body's content with the hero picture at its top right. The cards flow around it on wide
 * windows (the cards are flex boxes, which sit beside a float instead of under it, and are
 * as wide as the room allows); on narrow windows the picture is left out.
 */
export function TogetherContent({ children }: { children: ReactNode }) {
  const look = LOOKS[useContext(KindContext)];
  return (
    <div className="flow-root">
      <img
        src={look.hero}
        alt=""
        aria-hidden="true"
        data-hero={look.heroName}
        className="pointer-events-none float-right mb-3 ml-4 hidden w-[34%] max-w-72 md:block"
      />
      <div className="[&>*+*]:mt-4 [&>p]:flow-root">{children}</div>
    </div>
  );
}

/** A card of the dialogs. */
export const CARD = "rounded-xl border bg-card/90 p-4 dark:bg-card/85";

/** A toggle group item of the dialogs: large, filled with the primary colour when on. */
export const CHOICE =
  "h-9 gap-2 rounded-lg px-4 text-sm font-semibold data-[state=on]:bg-primary data-[state=on]:text-primary-foreground";
