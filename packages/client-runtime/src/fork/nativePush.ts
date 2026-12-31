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
  /** The session number of each connected machine. A reconnect can change only the number. */
  readonly sessions: () => ReadonlyMap<EnvironmentId, number>;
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
  /** Resolves when a removal has waited long enough for its server. */
  readonly leaveTimeout: () => Promise<void>;
}

export type NativePushTestOutcome =
  | { readonly type: "delivered"; readonly count: number }
  /** `answers`: one per server that sent no push. */
  | { readonly type: "failed"; readonly answers: ReadonlyArray<string> };

/** The last registration on a session. A new session has none, because its server may be new. */
interface Registration {
  readonly deviceId: string;
  readonly token: string;
  readonly done: Promise<void>;
  state: "pending" | "accepted" | "refused";
}
interface Link {
  readonly session: number;
  registration: Registration | null;
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function createNativePush(deps: NativePushDeps) {
  const links = new Map<EnvironmentId, Link>();
  /** Machines whose removal runs. They get no new key. */
  const leaving = new Set<string>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };

  const observe = () => {
    const sessions = deps.sessions();
    for (const id of links.keys()) if (!sessions.has(id)) links.delete(id);
    for (const [id, session] of sessions) {
      if (links.get(id)?.session !== session) links.set(id, { session, registration: null });
    }
  };

  /** Deletes the keys of these machines at once. Resolves when their servers know, or cannot. */
  const forget = (gone: (id: string) => boolean): Promise<unknown> => {
    const removed = Object.entries(deps.load() ?? {}).filter(([id]) => gone(id));
    if (removed.length === 0) return Promise.resolve();
    deps.save(Object.fromEntries(Object.entries(deps.load() ?? {}).filter(([id]) => !gone(id))));
    return Promise.allSettled(
      removed.map(async ([key, { deviceId }]) => {
        const id = key as EnvironmentId;
        const link = links.get(id);
        if (link === undefined) return;
        // After its own registration, but apart from any later one.
        const { registration } = link;
        const late = registration?.state === "pending";
        link.registration = null;
        await registration?.done.catch(() => undefined);
        const unregistered = deps.unregister(id, { deviceId });
        if (late) {
          // It may have replaced a newer one: a server keeps one device for each token.
          link.registration = null;
          void sync();
        }
        await unregistered;
      }),
    );
  };

  /** The identity for a machine that the owner keeps, made on first use. Null while off. */
  const identityFor = (id: EnvironmentId): NativePushIdentity | null => {
    const machines = deps.load();
    if (machines === null || leaving.has(id) || deps.savedEnvironmentIds()?.has(id) === false)
      return null;
    const known = machines[id];
    if (known) return known;
    const identity = deps.newIdentity();
    deps.save({ ...machines, [id]: identity });
    return identity;
  };

  /**
   * Resolves whether the server has this phone. A session gets one request for each token; only
   * `retry` repeats a refused one.
   */
  const register = async (id: EnvironmentId, link: Link, token: string, retry: boolean) => {
    const identity = identityFor(id);
    if (identity === null) return false;
    const { deviceId } = identity;
    let last = link.registration;
    if (
      last?.deviceId !== deviceId ||
      last.token !== token ||
      (retry && last.state === "refused")
    ) {
      const next: Registration = {
        deviceId,
        token,
        done: deps.register(id, { ...identity, token }),
        state: "pending",
      };
      next.done.then(
        () => void (next.state = "accepted"),
        () => void (next.state = "refused"),
      );
      link.registration = last = next;
    }
    await last.done;
    return true;
  };

  const registerWithAll = async (token: string, retry: boolean): Promise<number> => {
    observe();
    const results = await Promise.all(
      Array.from(links, ([id, link]) => register(id, link, token, retry).catch(() => false)),
    );
    return results.filter(Boolean).length;
  };

  const sync = async (retry = false) => {
    if (deps.load() === null) return;
    const saved = deps.savedEnvironmentIds();
    if (saved !== null) void forget((id) => !saved.has(id as EnvironmentId));
    const token = await deps.readToken().catch(() => null);
    if (token !== null) await registerWithAll(token, retry);
  };

  const testMachine = async (id: EnvironmentId, link: Link, token: string): Promise<string> => {
    let answer = "unknown-device";
    // A server that lost this phone gets it again, and one more try.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!(await register(id, link, token, true))) return answer;
      const deviceId = deps.load()?.[id]?.deviceId;
      if (deviceId === undefined) return answer;
      answer = (await deps.test(id, { deviceId })).result;
      if (answer !== "gone" && answer !== "unknown-device") return answer;
      link.registration = null;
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

    /**
     * Forgets removed machines, and registers with each connected one that misses this phone.
     * `retry` also asks the servers that refused.
     */
    sync,

    /**
     * Turns push on. Resolves how many servers accepted the phone, or null when it was turned off
     * meanwhile. Without a token it rejects and stays off.
     */
    enable: async (): Promise<number | null> => {
      const token = await deps.readToken();
      if (deps.load() === null) deps.save({});
      changed();
      const count = await registerWithAll(token, true);
      return deps.load() === null ? null : count;
    },

    /** Turns push off at once. */
    disable: () => {
      void forget(() => true);
      deps.save(null);
      changed();
    },

    /** Runs the owner's removal of a machine. The key goes first, and its server hears of it. */
    leave: async <A>(id: EnvironmentId, remove: () => Promise<A>): Promise<A> => {
      leaving.add(id);
      try {
        await Promise.race([forget((each) => each === id), deps.leaveTimeout()]);
        return await remove();
      } finally {
        leaving.delete(id);
        // A removal that failed leaves a machine that needs a key again.
        void sync();
      }
    },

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
