import { useLayoutEffect, useRef } from "react";

/**
 * Fork: reads what a component shows, also long after a click. It answers null once the component
 * is gone: nobody knows then who is in the group, so an action leaves the rest as it is.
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
