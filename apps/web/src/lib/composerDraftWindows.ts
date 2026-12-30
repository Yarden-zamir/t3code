/**
 * Fork: a draft that is open in two windows. They share storage and not memory, so each window
 * compares what it holds with what the other one saved.
 */
import * as Equal from "effect/Equal";

type Item = { readonly id?: unknown };
interface SavedDraft {
  readonly prompt?: string;
  readonly replyTo?: unknown;
}
interface DraftsOf<Draft> {
  readonly draftsByThreadKey: Readonly<Record<string, Draft>>;
}
type SavedDrafts = Readonly<Record<string, SavedDraft>>;

const LISTS = [
  "attachments",
  "files",
  "terminalContexts",
  "previewAnnotations",
  "reviewComments",
  "threadContexts",
  "environmentContexts",
] as const;

/** What the user put into a saved draft, or null for one without content. */
function contentOf(draft: SavedDraft | undefined) {
  if (draft === undefined) return null;
  const lists = draft as Partial<Record<(typeof LISTS)[number], ReadonlyArray<Item>>>;
  const ids = LISTS.map((list) => (lists[list] ?? []).map(({ id }) => id));
  const prompt = draft.prompt ?? "";
  return prompt.trim() === "" && ids.flat().length === 0 && draft.replyTo === undefined
    ? null
    : { prompt, ids, replyTo: draft.replyTo };
}

/**
 * The drafts of this window for a save. One that it sent or discarded reads as unchanged when
 * another window edited it since, so the save keeps the text of that window.
 */
export function withoutEditedElsewhere<Draft extends SavedDraft>(
  { draftsByThreadKey: stored }: DraftsOf<Draft>,
  { draftsByThreadKey: local }: DraftsOf<Draft>,
  { draftsByThreadKey: baseline }: DraftsOf<Draft>,
): Readonly<Record<string, Draft>> {
  const kept = Object.entries(baseline).filter(([key, before]) => {
    const mine = contentOf(before);
    const theirs = contentOf(stored[key]);
    return (
      mine !== null &&
      theirs !== null &&
      contentOf(local[key]) === null &&
      !Equal.equals(theirs, mine)
    );
  });
  return kept.length === 0 ? local : { ...local, ...Object.fromEntries(kept) };
}

const savedDraftsOf = (text: string | null): SavedDrafts => {
  try {
    const saved = JSON.parse(text ?? "null") as {
      readonly state?: { readonly draftsByThreadKey?: SavedDrafts };
    } | null;
    return saved?.state?.draftsByThreadKey ?? {};
  } catch {
    return {};
  }
};

/**
 * The drafts that another window sent or discarded, and that this window holds as a mere copy:
 * the same content, or the content that it loaded and never changed. A text that the user typed
 * here and that differs from what the other window had is not one of them.
 */
export function draftsEndedElsewhere(input: {
  readonly before: string | null;
  readonly after: string | null;
  readonly local: SavedDrafts;
  readonly loaded: SavedDrafts;
}): ReadonlyArray<string> {
  // An emptied storage says nothing about a draft.
  if (input.before === null || input.after === null) return [];
  const after = savedDraftsOf(input.after);
  return Object.entries(savedDraftsOf(input.before)).flatMap(([key, saved]) => {
    const ended = contentOf(saved);
    const mine = contentOf(input.local[key]);
    if (ended === null || mine === null || contentOf(after[key]) !== null) return [];
    return Equal.equals(mine, ended) || Equal.equals(mine, contentOf(input.loaded[key]))
      ? [key]
      : [];
  });
}
