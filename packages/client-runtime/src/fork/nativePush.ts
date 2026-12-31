/**
 * Fork: native push from T3 servers to a phone app, without T3 Connect. The phone makes a random id
 * and a key, and registers both with its FCM token at each connected server. "On" means that the
 * phone has a key. The effects are passed in.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  NativePushDeviceInput,
  NativePushRegisterInput,
  NativePushTestResult,
} from "@t3tools/contracts/nativePush";

export type NativePushIdentity = Pick<NativePushRegisterInput, "deviceId" | "key">;

export interface NativePushDeps {
  readonly connectedEnvironmentIds: () => ReadonlyArray<EnvironmentId>;
  /** The saved identity in the secure storage of the phone. */
  readonly identity: {
    readonly load: () => NativePushIdentity | null;
    readonly create: () => NativePushIdentity;
    readonly clear: () => void;
  };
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

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function createNativePush(deps: NativePushDeps) {
  /** The device and token that each connected server last accepted. */
  const accepted = new Map<EnvironmentId, string>();
  const listeners = new Set<() => void>();
  // One at a time: a registration on its way must not reach a server after the removal.
  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <A>(run: () => Promise<A>): Promise<A> => {
    const next = tail.then(run);
    tail = next.catch(() => undefined);
    return next;
  };
  const changed = () => {
    for (const listener of listeners) listener();
  };

  const registerWithAll = async (identity: NativePushIdentity, token: string): Promise<number> => {
    const connected = deps.connectedEnvironmentIds();
    // A server that reconnects registers again: it may have restarted with another state folder.
    for (const id of accepted.keys()) if (!connected.includes(id)) accepted.delete(id);
    const signature = `${identity.deviceId}|${token}`;
    const results = await Promise.all(
      connected.map(async (id) => {
        if (accepted.get(id) === signature) return true;
        try {
          await deps.register(id, { ...identity, token });
          accepted.set(id, signature);
          return true;
        } catch {
          return false;
        }
      }),
    );
    return results.filter(Boolean).length;
  };

  return {
    enabled: () => deps.identity.load() !== null,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** Registers with each connected server that misses this phone. Does nothing while off. */
    sync: () =>
      inOrder(async () => {
        const identity = deps.identity.load();
        if (identity === null) return;
        const token = await deps.readToken().catch(() => null);
        if (token !== null) await registerWithAll(identity, token);
      }),

    /** Turns push on. Resolves how many servers accepted the phone. Without a token it stays off. */
    enable: () =>
      inOrder(async () => {
        const token = await deps.readToken();
        const count = await registerWithAll(deps.identity.load() ?? deps.identity.create(), token);
        changed();
        return count;
      }),

    /** Removes the phone from each connected server and forgets the key, so late pushes fail. */
    disable: () =>
      inOrder(async () => {
        const identity = deps.identity.load();
        if (identity === null) return;
        // First, so nothing shows from now on, also when a server does not answer.
        deps.identity.clear();
        accepted.clear();
        changed();
        await Promise.allSettled(
          deps
            .connectedEnvironmentIds()
            .map((id) => deps.unregister(id, { deviceId: identity.deviceId })),
        );
      }),

    /** Asks each connected server for a test push. */
    test: () =>
      inOrder(async (): Promise<NativePushTestOutcome> => {
        const identity = deps.identity.load();
        if (identity === null) return { type: "failed", answers: [] };
        const connected = deps.connectedEnvironmentIds();
        const answers = (
          await Promise.all(
            connected.map((id) =>
              deps.test(id, { deviceId: identity.deviceId }).then(({ result }) => {
                // The server dropped the phone, so the next sync has to register it again.
                if (result === "gone" || result === "unknown-device") accepted.delete(id);
                return result;
              }, messageOf),
            ),
          )
        ).filter((answer) => answer !== "delivered");
        return answers.length === 0 && connected.length > 0
          ? { type: "delivered", count: connected.length }
          : { type: "failed", answers };
      }),
  };
}
