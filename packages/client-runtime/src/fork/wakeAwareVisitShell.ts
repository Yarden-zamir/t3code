import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { parseThreadKey, threadKey } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { threadWokeAt } from "../state/threadSettled.ts";

/**
 * Fork: the shell that a thread visit tracker follows, with the time of the wake that shows. A
 * scheduled wake changes nothing on the server, so the shell is read again when one is due, and an
 * open thread does not stay marked as woken. Web and upstream's phone app have their own copies.
 */
export function createWakeAwareVisitShell(
  threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>,
) {
  const family = Atom.family((key: string) =>
    Atom.make((get) => {
      const shell = get(threadShellAtom(parseThreadKey(key)));
      if (shell === null) return null;
      // oxlint-disable-next-line effecttsgo/global-date -- Atom reads run outside an Effect runtime
      const nowMs = Date.now();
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
