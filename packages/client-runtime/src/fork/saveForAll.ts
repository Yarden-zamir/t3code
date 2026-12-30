/** Fork: what the apps say when a save with "All environments" did not reach kitshn (MM-411). */
import type { SaveForAllResult, SharedSave } from "@t3tools/contracts/forkSaveForAll";
import type { ScopedSettingValues, SettingValues } from "@t3tools/contracts/machineMap";
import * as Struct from "effect/Struct";
import { type M, msg } from "gt-i18n";

export type NotSharedReason = SaveForAllResult["status"] | "nobody";

/** A setting key as words, such as "Branch name prefix". */
const settingName = (key: string) => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const sharedKeys = ({ values }: SharedSave) => [
  ...Object.keys(values.server),
  ...Object.keys(values.client),
];

/** What stays of a share after a newer save of `keys`. */
export const withoutKeys = (share: SharedSave, keys: ReadonlyArray<string>): SharedSave => {
  const rest = (part: ScopedSettingValues): ScopedSettingValues => ({
    server: Struct.omit(part.server, keys),
    client: Struct.omit(part.client, keys),
  });
  return { values: rest(share.values), replaces: rest(share.replaces) };
};

/** One of the connected machines publishes: the first that can, and rather one on kitshn. */
export const choosePublisher = <Id>(
  connected: ReadonlyArray<Id>,
  canSave: (id: Id) => boolean,
  isOnKitshn: (id: Id) => boolean,
): Id | null => {
  const able = connected.filter(canSave);
  return able.find(isOnKitshn) ?? able[0] ?? null;
};

/**
 * Collects the steps of a slider. Each value goes out one pause after its own last step. `later`
 * runs its argument after the pause.
 */
export function createSharePause<Id>(
  send: (publisher: Id, share: SharedSave) => void,
  later: (flush: () => void) => void,
) {
  /** The last step of each setting. Settings of one step go in one request. */
  const waiting = new Map<string, object>();
  const steps = new Set<() => void>();
  return {
    /** `known` are the shared values of now, to see later whether another machine changed one. */
    add: (publisher: Id, values: SettingValues, known: SettingValues) => {
      const flush = () => {
        steps.delete(flush);
        const keys = Object.keys(values).filter((key) => waiting.get(key) === flush);
        for (const key of keys) waiting.delete(key);
        if (keys.length === 0) return;
        const pick = (from: SettingValues) => ({ server: {}, client: Struct.pick(from, keys) });
        send(publisher, { values: pick(values), replaces: pick(known) });
      };
      for (const key of Object.keys(values)) waiting.set(key, flush);
      steps.add(flush);
      later(flush);
    },
    flush: () => {
      for (const flush of steps) flush();
    },
  };
}

/** Null when the user has nothing to know. `nobody`: no connected machine could publish. */
export function notSharedNotice(keys: ReadonlyArray<string>, status: NotSharedReason, m: M) {
  if (status === "published" || status === "notOnKitshn") return null;
  return {
    title: m(msg`Not shared: ${{ settings: keys.map(settingName).join(", ") }}`),
    description:
      status === "failed"
        ? m(msg("It is saved, but kitshn did not take it for your other machines."))
        : status === "refused"
          ? m(msg("Another machine changed it meanwhile, and that value stays."))
          : m(
              msg(
                "It is saved on the connected machines, but none of them could share it. Update T3 Code there.",
              ),
            ),
    tryAgain: status === "failed" ? m(msg("Try again")) : null,
  };
}
