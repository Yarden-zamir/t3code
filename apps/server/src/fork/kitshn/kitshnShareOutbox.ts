/**
 * Fork: the settings that a person saved for all machines and that kitshn does not have yet
 * (K-709). They stay here, also over a restart, until the shared part holds them. A value that
 * another machine shared meanwhile wins, so an old change never replaces a newer one.
 */
import {
  type ScopedSettingValues,
  SettingScope,
  type SettingValues,
} from "@t3tools/contracts/machineMap";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { readStateFile } from "./kitshnStateFile.ts";

/** A missing value is null here, because JSON has no undefined. */
const sameValue = (left: unknown, right: unknown) =>
  stableStringify(left ?? null) === stableStringify(right ?? null);

/** A search address of the owner can hold a key, so it stays out of the files. */
const isPrivate = (scope: SettingScope, key: string) =>
  scope === "client" && key === "browserCustomSearchUrl";
export const withoutPrivateSettings = (values: SettingValues): SettingValues =>
  Object.fromEntries(Object.entries(values).filter(([key]) => !isPrivate("client", key)));

const Waiting = Schema.Struct({
  scope: SettingScope,
  key: Schema.String,
  value: Schema.Unknown,
  /**
   * The shared values that this change replaces: the one of the moment it was saved, and earlier
   * values of this machine that kitshn can have taken without an answer. Null is no value.
   */
  replaces: Schema.Array(Schema.Unknown),
});
type Waiting = typeof Waiting.Type;
const OutboxFile = Schema.fromJsonString(
  Schema.Struct({ machineId: Schema.String, waiting: Schema.Array(Waiting) }),
);
const decodeOutbox = Schema.decodeEffect(OutboxFile);
const encodeOutbox = Schema.encodeEffect(OutboxFile);

/** What one try does with the waiting changes, given the shared part of kitshn. */
export interface SharePlan {
  readonly next: ScopedSettingValues;
  readonly send: ReadonlyArray<Waiting>;
  /** kitshn has the value already, or another machine shared a later one. */
  readonly done: ReadonlyArray<Waiting>;
}

/** The shared part still has a value that the change replaces. */
const isDue = ({ scope, key, value, replaces }: Waiting, shared: ScopedSettingValues) => {
  const current = shared[scope][key];
  return !sameValue(current, value) && replaces.some((old) => sameValue(old, current));
};

const idOf = (scope: SettingScope, key: string) => `${scope}:${key}`;

export const makeShareOutbox = (filePath: string) => {
  let machineId: string | null = null;
  const waiting = new Map<string, Waiting>();
  /** The changes of `waiting` that a request carried, so kitshn can have them. */
  const tried = new Set<Waiting>();
  /** The changes that kitshn took, until its push shows them. */
  const taken = new Map<string, Waiting>();
  let loaded = false;
  // One write at a time, so the file ends with the last changes.
  const writes = Semaphore.makeUnsafe(1);

  const load = Effect.gen(function* () {
    if (loaded) return;
    const file = yield* readStateFile(filePath, decodeOutbox);
    // Two callers can read at once. The first one counts.
    if (loaded) return;
    loaded = true;
    if (file === "damaged") {
      return yield* Effect.logWarning(
        "kitshn settings: the settings that waited to be shared are lost, their file is damaged.",
      );
    }
    if (file === null || (machineId !== null && machineId !== file.machineId)) return;
    machineId = file.machineId;
    for (const change of file.waiting) {
      const id = idOf(change.scope, change.key);
      // A change that was saved before the file could be read is newer.
      if (waiting.has(id)) continue;
      waiting.set(id, change);
      tried.add(change);
    }
  });

  const save = Effect.gen(function* () {
    // Before the first read, a write could lose the changes of the file.
    yield* load;
    const contents = yield* encodeOutbox({
      machineId: machineId ?? "",
      waiting: [...waiting.values()].filter(({ scope, key }) => !isPrivate(scope, key)),
    });
    yield* writeFileStringAtomically({ filePath, contents });
  }).pipe(writes.withPermit);

  return {
    load,
    save,
    isEmpty: () => waiting.size === 0,
    /** Changes of another join of this machine belong to another set of machines. */
    keepOnly: (id: string) => {
      if (machineId !== null && machineId !== id) {
        waiting.clear();
        taken.clear();
      }
      machineId = id;
    },
    /** `current` is the shared value that kitshn said last. */
    add: (change: Omit<Waiting, "replaces">, current: unknown) => {
      const id = idOf(change.scope, change.key);
      const old = waiting.get(id);
      const before = taken.get(id);
      const replaces =
        old === undefined
          ? [current ?? null, ...(before === undefined ? [] : [before.value])]
          : tried.has(old)
            ? [...old.replaces, old.value]
            : old.replaces;
      if (old !== undefined) tried.delete(old);
      waiting.set(id, { ...change, replaces });
    },
    plan: (shared: ScopedSettingValues): SharePlan => {
      const next = { server: { ...shared.server }, client: { ...shared.client } };
      const send: Array<Waiting> = [];
      const done: Array<Waiting> = [];
      for (const change of waiting.values()) {
        const { scope, key, value } = change;
        if (isDue(change, shared)) {
          next[scope][key] = value;
          send.push(change);
        } else done.push(change);
      }
      return { next, send, done };
    },
    markTried: (changes: ReadonlyArray<Waiting>) => {
      for (const change of changes) tried.add(change);
    },
    /** A key that got a newer change meanwhile stays. */
    remove: (changes: ReadonlyArray<Waiting>) => {
      for (const change of changes) {
        const id = idOf(change.scope, change.key);
        if (waiting.get(id) === change) waiting.delete(id);
        tried.delete(change);
      }
    },
    /** After `remove` of a change that kitshn took. `shared` is what its pushes said until now. */
    take: (changes: ReadonlyArray<Waiting>, shared: ScopedSettingValues | null) => {
      for (const change of changes) {
        // The push can be here before the answer.
        if (shared !== null && !isDue(change, shared)) continue;
        taken.set(idOf(change.scope, change.key), change);
      }
    },
    /** A push showed the taken change, or a later one of another machine. */
    settle: (shared: ScopedSettingValues) => {
      for (const [id, change] of taken) if (!isDue(change, shared)) taken.delete(id);
    },
    /**
     * `value` from kitshn is a change that this machine saved itself, or a value that the change
     * replaces. This machine can have its own value since then.
     */
    covers: (scope: SettingScope, key: string, value: unknown) =>
      [waiting, taken].some((changes) => {
        const change = changes.get(idOf(scope, key));
        return (
          change !== undefined &&
          [change.value, ...change.replaces].some((known) => sameValue(known, value))
        );
      }),
    /** `values` with the changes over them that the pushes of kitshn do not show yet. */
    over: (scope: SettingScope, values: SettingValues): SettingValues => ({
      ...values,
      ...Object.fromEntries(
        [...taken.values(), ...waiting.values()]
          .filter((change) => change.scope === scope)
          .map(({ key, value }) => [key, value]),
      ),
    }),
    keys: () => {
      const keysOf = (scope: SettingScope) =>
        [...waiting.values()].filter((change) => change.scope === scope).map(({ key }) => key);
      return { server: keysOf("server"), client: keysOf("client") };
    },
  };
};
