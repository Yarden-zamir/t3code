/**
 * Fork: Web Push. Browsers subscribe with the server VAPID key, and the server pushes on the
 * events of `pushAttention.ts`. The key is in the secret store, subscriptions in
 * `<stateDir>/web-push.json`. With no subscription, the service reads no thread.
 */
import { type EnvironmentId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  WebPushError,
  type WebPushMessage,
  type WebPushSubscribeInput,
  type WebPushTestResult,
  WebPushSubscription,
} from "@t3tools/contracts/webPush";
import {
  generateVapidJwk,
  pushThreadNotificationTag,
  sendPush,
  type VapidKey,
  vapidKey,
} from "@t3tools/shared/webPush";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { makeAttentionWatcher } from "../pushAttention.ts";
import { makeSavedList } from "../savedList.ts";

const KEY_SECRET_NAME = "web-push-vapid-jwk";

const SavedSubscription = Schema.Struct({
  ...WebPushSubscription.fields,
  origin: TrimmedNonEmptyString,
});
type SavedSubscription = typeof SavedSubscription.Type;

function messageFor(
  environmentId: EnvironmentId,
  thread: OrchestrationV2ThreadShell,
  title: string,
): WebPushMessage {
  // The same tag as `ThreadNotificationCoordinator`.
  return {
    title,
    body: thread.title,
    tag: pushThreadNotificationTag(environmentId, thread.id),
    url: `/${environmentId}/${thread.id}`,
  };
}

/** The VAPID JWT needs a contact. The origin of the page is the closest one this server knows. */
const subjectFor = (subscription: SavedSubscription) => subscription.origin;

export class WebPush extends Context.Service<
  WebPush,
  {
    readonly publicKey: Effect.Effect<string, WebPushError>;
    readonly subscribe: (input: WebPushSubscribeInput) => Effect.Effect<void, WebPushError>;
    readonly test: (endpoint: string) => Effect.Effect<WebPushTestResult, WebPushError>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/fork/webPush/WebPush") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const subscriptions = yield* makeSavedList({
    name: "Web Push",
    file: "web-push.json",
    field: "subscriptions",
    item: SavedSubscription,
  });
  const updateSubscriptions = (change: Parameters<typeof subscriptions.update>[0]) =>
    subscriptions
      .update(change)
      .pipe(
        Effect.mapError(
          (cause) => new WebPushError({ operation: "save-subscriptions", detail: String(cause) }),
        ),
      );

  const readKeyText = Effect.gen(function* () {
    const saved = yield* secrets.get(KEY_SECRET_NAME);
    if (Option.isSome(saved)) return new TextDecoder().decode(saved.value);
    const created = yield* Effect.promise(generateVapidJwk);
    yield* secrets.create(KEY_SECRET_NAME, new TextEncoder().encode(created)).pipe(
      // Another request created the key first. Use that one.
      Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () => Effect.void),
    );
    const stored = yield* secrets.get(KEY_SECRET_NAME);
    if (Option.isNone(stored)) return yield* Effect.die("The Web Push key was not saved.");
    return new TextDecoder().decode(stored.value);
  });
  const key: Effect.Effect<VapidKey, WebPushError> = yield* Effect.cached(
    readKeyText.pipe(
      Effect.flatMap((text) => Effect.tryPromise({ try: () => vapidKey(text), catch: String })),
      Effect.filterOrFail(
        (loaded): loaded is NonNullable<typeof loaded> => loaded !== null,
        () => "The Web Push key is empty.",
      ),
      Effect.mapError(
        (cause) => new WebPushError({ operation: "read-key", detail: String(cause) }),
      ),
    ),
  );

  const removeEndpoint = (endpoint: string) =>
    updateSubscriptions((current) => current.filter((entry) => entry.endpoint !== endpoint));

  const deliver = Effect.fn("WebPush.deliver")(function* (
    subscription: SavedSubscription,
    message: WebPushMessage,
  ) {
    const vapid = yield* key;
    const result = yield* Effect.tryPromise({
      try: () => sendPush(subscription, message, vapid, subjectFor(subscription)),
      catch: (cause) => new WebPushError({ operation: "send", detail: String(cause) }),
    });
    if (result === "gone") yield* removeEndpoint(subscription.endpoint);
    return result;
  });

  const deliverToAll = (targets: ReadonlyArray<SavedSubscription>, message: WebPushMessage) =>
    Effect.forEach(
      targets,
      (target) =>
        deliver(target, message).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Web Push delivery failed", { detail: error.message }),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );

  const start = yield* makeAttentionWatcher({
    name: "Web Push",
    hasTargets: subscriptions.get.pipe(Effect.map((targets) => targets.length > 0)),
    notify: (notice) =>
      subscriptions.get.pipe(
        Effect.flatMap((targets) =>
          deliverToAll(targets, messageFor(notice.environmentId, notice.thread, notice.title)),
        ),
      ),
  });

  return WebPush.of({
    publicKey: key.pipe(Effect.map((loaded) => loaded.publicKey)),
    subscribe: Effect.fn("WebPush.subscribe")(function* (input) {
      const entry = { ...input.subscription, origin: input.origin };
      const current = (yield* subscriptions.get).find((saved) => saved.endpoint === entry.endpoint);
      // Each page load subscribes again. Write only a change.
      if (
        current?.p256dh === entry.p256dh &&
        current.auth === entry.auth &&
        current.origin === entry.origin
      ) {
        return;
      }
      yield* updateSubscriptions((saved) => [
        ...saved.filter((other) => other.endpoint !== entry.endpoint),
        entry,
      ]);
    }),
    test: Effect.fn("WebPush.test")(function* (endpoint) {
      const target = (yield* subscriptions.get).find((entry) => entry.endpoint === endpoint);
      if (target === undefined) return { result: "unknown-subscription" as const };
      const result = yield* deliver(target, {
        title: "T3 Code",
        body: "Notifications from this server work on this device.",
        tag: "web-push-test",
        url: "/",
      });
      return { result };
    }),
    start,
  });
});

export const layer = Layer.effect(WebPush, make);

/** Starts the thread watcher. */
export const layerWorker = Layer.effectDiscard(
  WebPush.pipe(Effect.flatMap((service) => service.start())),
);
