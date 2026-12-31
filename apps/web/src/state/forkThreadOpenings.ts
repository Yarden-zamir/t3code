import { toServerClock } from "@t3tools/client-runtime/clock";
import type { ScrollTargetVisit } from "@t3tools/client-runtime/fork/scrollTargets";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { ThreadOpenLedger } from "@t3tools/client-runtime/state/thread-search";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { latestResultCompletedAt } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { makeOpeningValues } from "./forkOpeningValues";
import { environmentThreadShells } from "./threads";

/*
 * Fork: how far a thread was read when this client opened it, for "First unread message". Each way
 * to open a thread claims the open in `threadOpens` before it sends the visit that moves
 * `lastVisitedAt`, so that is where the value is taken. A thread that is shown without a claim
 * before it gives its value as it mounts.
 */

/** Undefined until the thread list arrived. Null: the thread was never read. */
export function readForkThreadVisit(key: string): ScrollTargetVisit | null | undefined {
  const ref = parseThreadKey(key);
  const shell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  if (shell === null) return undefined;
  if (!shell.lastVisitedAt) return null;
  const resultAt = shell.source ? latestResultCompletedAt(shell.source) : null;
  return {
    readUntil: shell.lastVisitedAt,
    openedAt: new Date(toServerClock(ref.environmentId, Date.now())).toISOString(),
    resultAt: resultAt === null ? null : DateTime.formatIso(resultAt),
    // After a quiet check, the result is of an earlier run that the thread list does not name.
    resultRunId: shell.source?.latestRunQuiet === true ? null : (shell.latestRun?.runId ?? null),
  };
}

const openings = makeOpeningValues(readForkThreadVisit, () => Date.now());

/** The thread is on screen from now on. Returns its value of the pick that opened it, or of now. */
export const showForkThread = openings.show;

export function withForkThreadOpenings(ledger: ThreadOpenLedger): ThreadOpenLedger {
  return {
    ...ledger,
    claim: (environmentId, threadId, now) => {
      const key = threadKey({ environmentId, threadId: ThreadId.make(threadId) });
      openings.pick(key);
      return ledger.claim(environmentId, threadId, now);
    },
  };
}
