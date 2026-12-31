/**
 * Fork: native push from T3 servers to a phone app, without T3 Connect. The phone makes an id and a
 * key for each machine and registers them there with its FCM token. A push shows only while the
 * phone has the key of its machine, so to delete a key is to silence that machine, also an offline
 * one. The effects are passed in.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  NativePushDeviceInput,
  NativePushRegisterInput,
  NativePushTestResult,
} from "@t3tools/contracts/nativePush";

export type NativePushIdentity = Pick<NativePushRegisterInput, "deviceId" | "key">;
/** The identity that each machine got, by environment id. */
export type NativePushMachines = Readonly<Record<string, NativePushIdentity>>;

export interface NativePushDeps {
  readonly connectedEnvironmentIds: () => ReadonlyArray<EnvironmentId>;
  /** The machines that the owner keeps, connected or not. Null until they are read. */
  readonly savedEnvironmentIds: () => ReadonlySet<EnvironmentId> | null;
  /** The secure storage of the phone. Null means that push is off. */
  readonly load: () => NativePushMachines | null;
  readonly save: (machines: NativePushMachines | null) => void;
  readonly newIdentity: () => NativePushIdentity;
  /** The FCM token of the app. Rejects when Firebase gives none. */
  readonly readToken: () => Promise<string>;
  /** The requests reject when a server refuses or does not answer. */
  readonly register: (id: EnvironmentId, input: NativePushRegisterInput) => Promise<void>;
  readonly unregister: (id: EnvironmentId, input: NativePushDeviceInput) => Promise<void>;
  readonly test: (id: EnvironmentId, input: NativePushDeviceInput) => Promise<NativePushTestResult>;
}

export type NativePushTestOutcome =
  | { readonly type: "delivered"; readonly count: number }
  /** `answers`: one per server that sent no push. */
  | { readonly type: "failed"; readonly answers: ReadonlyArray<string> };

/** One connection of a machine. A reconnect makes a new one, which has to register again. */
interface Link {
  /** The id and token that the server accepted on this connection. */
  accepted: string | null;
  /** Requests of one connection run in order, so a removal always follows a registration. */
  tail: Promise<unknown>;
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function createNativePush(deps: NativePushDeps) {
  const links = new Map<EnvironmentId, Link>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };

  const observe = () => {
    const connected = deps.connectedEnvironmentIds();
    for (const id of links.keys()) if (!connected.includes(id)) links.delete(id);
    for (const id of connected) {
      if (!links.has(id)) links.set(id, { accepted: null, tail: Promise.resolve() });
    }
  };

  const inOrder = <A>(link: Link, run: () => Promise<A>): Promise<A> => {
    const next = link.tail.then(run);
    link.tail = next.catch(() => undefined);
    return next;
  };

  /** Deletes the keys of these machines at once. Resolves when their servers know, or cannot. */
  const forget = (gone: (id: string) => boolean): Promise<unknown> => {
    const removed = Object.entries(deps.load() ?? {}).filter(([id]) => gone(id));
    if (removed.length === 0) return Promise.resolve();
    deps.save(Object.fromEntries(Object.entries(deps.load() ?? {}).filter(([id]) => !gone(id))));
    return Promise.allSettled(
      removed.map(([key, { deviceId }]) => {
        const id = key as EnvironmentId;
        const link = links.get(id);
        return link && inOrder(link, () => deps.unregister(id, { deviceId }));
      }),
    );
  };

  /** The identity for a machine that the owner keeps, made on first use. Null while off. */
  const identityFor = (id: EnvironmentId): NativePushIdentity | null => {
    const machines = deps.load();
    if (machines === null || deps.savedEnvironmentIds()?.has(id) === false) return null;
    const known = machines[id];
    if (known) return known;
    const identity = deps.newIdentity();
    deps.save({ ...machines, [id]: identity });
    return identity;
  };

  /** Resolves whether the server has this phone. */
  const register = (id: EnvironmentId, link: Link, token: string): Promise<boolean> =>
    inOrder(link, async () => {
      if (links.get(id) !== link) return false;
      const identity = identityFor(id);
      if (identity === null) return false;
      const signature = `${identity.deviceId}|${token}`;
      if (link.accepted === signature) return true;
      await deps.register(id, { ...identity, token });
      link.accepted = signature;
      return true;
    });

  const registerWithAll = async (token: string): Promise<number> => {
    observe();
    const results = await Promise.all(
      Array.from(links, ([id, link]) => register(id, link, token).catch(() => false)),
    );
    return results.filter(Boolean).length;
  };

  const testMachine = async (id: EnvironmentId, link: Link, token: string): Promise<string> => {
    let answer = "unknown-device";
    // A server that lost this phone gets it again, and one more try.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!(await register(id, link, token))) return answer;
      const deviceId = deps.load()?.[id]?.deviceId;
      if (deviceId === undefined) return answer;
      answer = (await inOrder(link, () => deps.test(id, { deviceId }))).result;
      if (answer !== "gone" && answer !== "unknown-device") return answer;
      link.accepted = null;
    }
    return answer;
  };

  return {
    enabled: () => deps.load() !== null,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** Notes which machines are connected. Call it at each change, so no reconnect is missed. */
    observe,

    /** Forgets removed machines, and registers with each connected one that misses this phone. */
    sync: async () => {
      if (deps.load() === null) return;
      const saved = deps.savedEnvironmentIds();
      if (saved !== null) void forget((id) => !saved.has(id as EnvironmentId));
      const token = await deps.readToken().catch(() => null);
      if (token !== null) await registerWithAll(token);
    },

    /**
     * Turns push on. Resolves how many servers accepted the phone, or null when it was turned off
     * meanwhile. Without a token it rejects and stays off.
     */
    enable: async (): Promise<number | null> => {
      const token = await deps.readToken();
      if (deps.load() === null) deps.save({});
      changed();
      const count = await registerWithAll(token);
      return deps.load() === null ? null : count;
    },

    /** Turns push off at once. */
    disable: () => {
      void forget(() => true);
      deps.save(null);
      changed();
    },

    /**
     * Call it before the owner's removal of a machine. The key goes at once. Resolves when the server
     * knows, and right away for a machine that is not connected.
     */
    leave: (id: EnvironmentId) => forget((each) => each === id),

    /** Asks each connected server for a test push. */
    test: async (): Promise<NativePushTestOutcome> => {
      if (deps.load() === null) return { type: "failed", answers: [] };
      observe();
      const targets = Array.from(links);
      const answers = await deps.readToken().then(
        (token) =>
          Promise.all(targets.map(([id, link]) => testMachine(id, link, token).catch(messageOf))),
        (cause) => [messageOf(cause)],
      );
      const failed = answers.filter((answer) => answer !== "delivered");
      return failed.length === 0 && answers.length > 0
        ? { type: "delivered", count: answers.length }
        : { type: "failed", answers: failed };
    },
  };
}
