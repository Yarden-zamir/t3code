import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isTerminalThread } from "@t3tools/contracts/forkTerminalThreads";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { toServerClock } from "../clock.ts";
import { parseThreadKey, threadKey } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { threadWokeAt } from "../state/threadSettled.ts";

/**
 * Fork: the shell for a visit tracker, with the wake that shows. A due wake needs no server update.
 * It goes by the server's clock, known once a session was open, because a visit ahead of that clock
 * covers replies nobody saw. A terminal thread has none: its terminal records its visits.
 */
export function createWakeAwareVisitShell(
  threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>,
  sessionGenerationAtom: (environmentId: EnvironmentId) => Atom.Atom<number>,
) {
  const family = Atom.family((key: string) =>
    Atom.make((get) => {
      const shell = get(threadShellAtom(parseThreadKey(key)));
      if (shell === null || isTerminalThread(shell)) return null;
      if (get(sessionGenerationAtom(shell.environmentId)) === 0) return { ...shell, wokeAt: null };
      // oxlint-disable-next-line effecttsgo/global-date -- Atom reads run outside an Effect runtime
      const nowMs = toServerClock(shell.environmentId, Date.now());
      const wokeAt = threadWokeAt(shell, { now: DateTime.formatIso(DateTime.makeUnsafe(nowMs)) });
      const wakeAtMs = shell.snoozedUntil == null ? NaN : Date.parse(shell.snoozedUntil);
      if (wokeAt === null && wakeAtMs > nowMs) {
        // oxlint-disable-next-line effecttsgo/global-timers -- Atom reads run outside an Effect runtime
        const timer = setTimeout(
          () => get.refreshSelf(),
          Math.min(wakeAtMs - nowMs + 50, 2_147_483_647),
        );
        get.addFinalizer(() => clearTimeout(timer));
      }
      return { ...shell, wokeAt };
    }).pipe(Atom.withLabel(`fork:thread-visit-shell:${key}`)),
  );
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}
