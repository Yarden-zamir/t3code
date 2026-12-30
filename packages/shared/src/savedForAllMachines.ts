/**
 * Fork: the values that this server or app saved for all machines, until kitshn says them back
 * (K-709). Such an echo is no change of another machine, so it must not replace a later local
 * value. In memory only: a restart before the echo forgets them.
 */
import { stableStringify } from "./relaySigning.ts";

export const makeSavedForAllMachines = () => {
  /** The saved values by key, oldest first: a save can follow before the echo of the one before. */
  const saved = new Map<string, ReadonlyArray<string>>();
  const indexOf = (key: string, value: unknown) =>
    saved.get(key)?.indexOf(stableStringify(value)) ?? -1;
  return {
    note: (values: Readonly<Record<string, unknown>>) => {
      for (const [key, value] of Object.entries(values)) {
        const before = saved.get(key) ?? [];
        const text = stableStringify(value);
        if (before.at(-1) !== text) saved.set(key, [...before, text]);
      }
    },
    isEcho: (key: string, value: unknown) => indexOf(key, value) >= 0,
    /** Call with each new value from kitshn. A value of another machine ends the wait of its key. */
    settle: (key: string, value: unknown) => {
      const index = indexOf(key, value);
      const later = index < 0 ? [] : (saved.get(key) ?? []).slice(index + 1);
      if (later.length > 0) saved.set(key, later);
      else saved.delete(key);
    },
  };
};
