/**
 * Fork: a send that goes on to the next thread. `threads.ts` loads this file, so it imports nothing
 * of the app: a loop from here through the navigation back to that module can block tests.
 */
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";

type Result = Parameters<typeof isAtomCommandInterrupted>[0] | { readonly _tag: "Success" } | null;

interface Onward {
  readonly threadKey: string;
  /** Runs as the message leaves, before the server answers. */
  readonly left: () => void;
  /** The message left and failed later. */
  readonly failed: () => void;
}

/** By thread: while one server still answers, the user already sends in the next thread. */
const onwards = new Map<string, Onward>();

/** The sends of this thread go on until `run` ends. */
export async function sendOnward(next: Onward, run: () => Promise<void>): Promise<void> {
  if (onwards.has(next.threadKey)) return;
  onwards.set(next.threadKey, next);
  try {
    await run();
  } finally {
    onwards.delete(next.threadKey);
  }
}

/** What a send of the thread reports: `sent` as it leaves, and `ended` with its result. */
export function reportSend(threadKey: string, onSent: (() => void) | undefined) {
  const next = onwards.get(threadKey);
  if (next === undefined || onSent === undefined) return { sent: onSent, ended: () => {} };
  let hasLeft = false;
  return {
    sent: () => {
      onSent();
      hasLeft = true;
      next.left();
    },
    ended: (result: Result) => {
      if (hasLeft && result?._tag === "Failure" && !isAtomCommandInterrupted(result)) next.failed();
    },
  };
}
