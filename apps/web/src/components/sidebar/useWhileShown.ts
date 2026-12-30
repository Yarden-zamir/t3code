import { useLayoutEffect, useRef } from "react";

/**
 * Fork: reads what a component shows, also long after a click. A closed sidebar keeps its lists, so
 * nothing stops then. A search takes the list out: it answers null, because the last list it knew
 * can be old, and a skill must not go to a thread that left the group since.
 */
export function useWhileShown<T>(shown: T): () => T | null {
  const latest = useRef<T | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a group action reads the group again before each thread, outside React
  useLayoutEffect(() => {
    latest.current = shown;
    return () => {
      latest.current = null;
    };
  });
  return () => latest.current;
}
