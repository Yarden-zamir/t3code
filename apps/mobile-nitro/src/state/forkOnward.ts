/**
 * Fork: a send that goes on to the next thread. `threads.ts` loads this file, so it imports nothing
 * of the app: a loop from here through the navigation back to that module can block tests.
 */
import { isAtomCommandOutcomeUnknown } from "@t3tools/client-runtime/state/runtime";

type Result =
  | Parameters<typeof isAtomCommandOutcomeUnknown>[0]
  | { readonly _tag: "Success" }
  | null;

/** `unconfirmed`: the answer of the server got lost, so the message can have arrived. */
export type SendProblem = "refused" | "unconfirmed";

/** What went wrong with a message or an answer that left. Null when nothing did. */
export function sendProblem(result: Result | undefined): SendProblem | null {
  if (result?._tag !== "Failure") return null;
  return isAtomCommandOutcomeUnknown(result) ? "unconfirmed" : "refused";
}

interface Onward {
  /** Runs as the message leaves, before the server answers. */
  readonly left: () => void;
  /** The message left and failed later. */
  readonly failed: (problem: SendProblem) => void;
}

/**
 * The sends that were started to go on and did not reach `reportSend` yet, by thread, the oldest
 * first. Each message takes its own entry, so a thread can send again before the server answers.
 */
const waiting = new Map<string, Onward[]>();

/** Starts a send of the thread that goes on. */
export async function sendOnward(
  threadKey: string,
  next: Onward,
  run: () => Promise<void>,
): Promise<void> {
  const queue = waiting.get(threadKey) ?? [];
  waiting.set(threadKey, queue);
  queue.push(next);
  try {
    await run();
  } finally {
    // A send that the composer refused never took it.
    const at = queue.indexOf(next);
    if (at !== -1) queue.splice(at, 1);
    if (queue.length === 0 && waiting.get(threadKey) === queue) waiting.delete(threadKey);
  }
}

/** What one message of the thread reports: `sent` as it leaves, and `ended` with its result. */
export function reportSend(threadKey: string, onSent: (() => void) | undefined) {
  const next = onSent === undefined ? undefined : waiting.get(threadKey)?.shift();
  if (next === undefined) return { sent: onSent, ended: () => {} };
  let hasLeft = false;
  return {
    sent: () => {
      onSent?.();
      hasLeft = true;
      next.left();
    },
    ended: (result: Result) => {
      const problem = hasLeft ? sendProblem(result) : null;
      if (problem !== null) next.failed(problem);
    },
  };
}
