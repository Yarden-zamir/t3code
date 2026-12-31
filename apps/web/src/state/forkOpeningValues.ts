/** A pick whose thread never showed does not count for a later open. */
const PICK_TO_SHOWN_MS = 30_000;

/**
 * Fork: a value of a thread as it was when the thread was opened. A pick in the palette is before
 * the thread shows, and other opens are as it shows. `read` gives undefined while it does not know.
 */
export function makeOpeningValues<A>(read: (key: string) => A | undefined, now: () => number) {
  let picked: { readonly key: string; readonly value: A; readonly at: number } | null = null;
  /** More than one while a thread moves between windows. */
  const shown = new Map<string, number>();
  return {
    /** Does nothing for a thread that shows: its visit tracker claims the same open again. */
    pick: (key: string) => {
      if (shown.has(key)) return;
      const value = read(key);
      if (value !== undefined) picked = { key, value, at: now() };
    },
    show: (key: string) => {
      const pick = picked?.key === key ? picked : null;
      if (pick) picked = null;
      shown.set(key, (shown.get(key) ?? 0) + 1);
      return {
        value: pick && now() - pick.at < PICK_TO_SHOWN_MS ? pick.value : read(key),
        hide: () => {
          const count = (shown.get(key) ?? 1) - 1;
          if (count > 0) shown.set(key, count);
          else shown.delete(key);
        },
      };
    },
  };
}
