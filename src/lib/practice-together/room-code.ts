/**
 * Room codes as a person types or pastes them (#270): `ABCD-EFGH-JKMN-PQRS-TVWX` on the same
 * network, `ABCD-EFGH` over the internet. Case, spaces and dashes do not matter: chat apps turn
 * hyphens into en or em dashes, and many people leave them out.
 */
import type { ConnectionKind } from "@/hooks/use-practice-together";

/** How many letters and digits a code of each connection type has. */
export const CODE_LENGTH: Record<ConnectionKind, number> = { lan: 20, internet: 8 };

/** The names the dialog gives the two connection types. */
export const KIND_LABEL: Record<ConnectionKind, string> = {
  lan: "Same network",
  internet: "Over the internet",
};

/** "a Same network" or "an Over the internet". */
const withArticle = (kind: ConnectionKind): string =>
  `${kind === "internet" ? "an" : "a"} ${KIND_LABEL[kind]}`;

/** A hyphen after every this many characters. */
const GROUP = 4;

/** Only the letters and digits of `raw`, in upper case. */
export function cleanCode(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

/** `raw` cleaned and grouped: a hyphen after every 4 characters, none at the end. */
export function groupCode(raw: string): string {
  const clean = cleanCode(raw);
  const groups: string[] = [];
  for (let i = 0; i < clean.length; i += GROUP) groups.push(clean.slice(i, i + GROUP));
  return groups.join("-");
}

/** Whether `char` is a letter or digit that counts towards the code. */
export const isCodeChar = (char: string): boolean => /^[A-Za-z0-9]$/.test(char);

/** How many letters and digits come before `index` in `text`. */
export function codeCharsBefore(text: string, index: number): number {
  let count = 0;
  for (const char of text.slice(0, index)) if (isCodeChar(char)) count++;
  return count;
}

/** Where the caret goes in the grouped `text` to come right after its `count`th letter or digit. */
export function caretAfter(text: string, count: number): number {
  if (count <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < text.length; i++) {
    if (isCodeChar(text[i]!) && ++seen === count) return i + 1;
  }
  return text.length;
}

export type CodeProblem =
  | { reason: "empty"; message: string }
  | { reason: "length"; message: string; length: number; expected: number }
  /** The code has the length of the other connection type's codes. */
  | {
      reason: "other-kind";
      message: string;
      length: number;
      expected: number;
      other: ConnectionKind;
    };

/** Why `raw` cannot be a room code for `kind`, or null when it can. */
export function codeProblem(kind: ConnectionKind, raw: string): CodeProblem | null {
  const length = cleanCode(raw).length;
  const expected = CODE_LENGTH[kind];
  if (length === 0) return { reason: "empty", message: "Type the room code the host gave you." };
  if (length === expected) return null;
  const other: ConnectionKind = kind === "lan" ? "internet" : "lan";
  if (length === CODE_LENGTH[other]) {
    return {
      reason: "other-kind",
      message: `This looks like ${withArticle(other)} code: it has ${length} letters and digits. ${KIND_LABEL[kind]} codes have ${expected}.`,
      length,
      expected,
      other,
    };
  }
  return {
    reason: "length",
    message: `${KIND_LABEL[kind]} codes have ${expected} letters and digits; this one has ${length}.`,
    length,
    expected,
  };
}
