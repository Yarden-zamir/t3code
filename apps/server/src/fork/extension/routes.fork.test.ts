import {
  AuthExtensionReadScope,
  AuthExtensionSettingsScope,
  AuthExtensionWatchScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BrowserExtensionError,
  DEFAULT_BROWSER_EXTENSION_SETTINGS,
} from "@t3tools/contracts/forkExtension";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import { describe, expect, it } from "vite-plus/test";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as BrowserExtensionService from "./BrowserExtensionService.ts";
import * as BrowserExtensionRoutes from "./routes.ts";

function makeTestApp(
  sessionScopes: ReadonlyArray<EnvironmentAuth.AuthenticatedSession["scopes"][number]> | null,
  options?: {
    readonly sessionRevoked?: Deferred.Deferred<void>;
    readonly eventStream?: Stream.Stream<
      { readonly type: "threadsChanged" },
      BrowserExtensionError
    >;
  },
) {
  const authLayer = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
    authenticateHttpRequest: () =>
      sessionScopes === null
        ? Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({}))
        : Effect.succeed({
            sessionId: AuthSessionId.make("sess-ext-1"),
            subject: "paired-client:ext",
            method: "bearer-access-token" as const,
            scopes: sessionScopes,
          }),
  } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]);

  const sessionsLayer = Layer.succeed(SessionStore.SessionStore, {
    awaitInvalidation: () =>
      options?.sessionRevoked ? Deferred.await(options.sessionRevoked) : Effect.never,
  } as unknown as SessionStore.SessionStore["Service"]);

  const serviceLayer = Layer.succeed(BrowserExtensionService.BrowserExtensionService, {
    bootstrap: (session) =>
      Effect.succeed({
        sessionId: session.sessionId,
        scopes: [...session.scopes],
        appearance: {
          defaultTheme: null,
          defaultAppearance: null,
          theme: null,
          threadCardLayout: null,
          providers: [],
          environment: {
            environmentId: EnvironmentId.make("env-1"),
            label: "Mac",
            machine: "laptop",
          },
        },
        settings: DEFAULT_BROWSER_EXTENSION_SETTINGS,
      }),
    getAppearance: Effect.die("unused"),
    matchThreads: () => Effect.succeed([]),
    matchBatch: () => Effect.succeed({}),
    recentThreads: () => Effect.succeed([]),
    setWatching: (input) =>
      input.kind === "pull-request" && input.number === 999
        ? Effect.fail(
            new BrowserExtensionError({
              code: "not_linked",
              message: "Pull request is not linked to this thread.",
            }),
          )
        : Effect.succeed({ watching: input.watching }),
    listAttached: () => Effect.succeed([]),
    updateSettings: (sessionId, patch) =>
      Effect.succeed({
        sessionId,
        label: "Browser Extension",
        browser: "Chrome",
        version: "0.1.0",
        connected: true,
        lastSeenAt: "2026-12-04T15:00:00.000Z",
        settings: {
          ...DEFAULT_BROWSER_EXTENSION_SETTINGS,
          ...(patch.showListBadges !== undefined ? { showListBadges: patch.showListBadges } : {}),
        },
      }),
    subscribeAttached: () => Stream.empty,
    streamEvents: () => options?.eventStream ?? Stream.empty,
  });

  const routeLayer = BrowserExtensionRoutes.layer.pipe(
    Layer.provide(Layer.mergeAll(authLayer, sessionsLayer, serviceLayer)),
  );
  return HttpRouter.toWebHandler(routeLayer);
}

describe("browser extension HTTP route scopes", () => {
  it("returns 401 for unauthenticated requests", async () => {
    const { handler, dispose } = makeTestApp(null);
    try {
      const res = await handler(new Request("http://localhost/api/extension/bootstrap"));
      expect(res.status).toBe(401);
    } finally {
      await dispose();
    }
  });

  it("allows read endpoints with extension:read and rejects watch and settings with 403", async () => {
    const { handler, dispose } = makeTestApp([AuthExtensionReadScope]);
    try {
      const boot = await handler(new Request("http://localhost/api/extension/bootstrap"));
      expect(boot.status).toBe(200);

      const watch = await handler(
        new Request("http://localhost/api/extension/watch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "pull-request",
            threadId: ThreadId.make("t-1"),
            host: "github.com",
            repository: "Yarden-zamir/t3code",
            number: 10,
            watching: true,
          }),
        }),
      );
      expect(watch.status).toBe(403);
      const watchBody = (await watch.json()) as { readonly requiredPermission: string };
      expect(watchBody.requiredPermission).toBe(AuthExtensionWatchScope);

      const settings = await handler(
        new Request("http://localhost/api/extension/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ showListBadges: false }),
        }),
      );
      expect(settings.status).toBe(403);
      const settingsBody = (await settings.json()) as { readonly requiredPermission: string };
      expect(settingsBody.requiredPermission).toBe(AuthExtensionSettingsScope);
    } finally {
      await dispose();
    }
  });

  it("allows watch and settings with their respective scopes and surfaces not_linked as 400", async () => {
    const { handler, dispose } = makeTestApp([
      AuthExtensionReadScope,
      AuthExtensionWatchScope,
      AuthExtensionSettingsScope,
    ]);
    try {
      const okWatch = await handler(
        new Request("http://localhost/api/extension/watch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "pull-request",
            threadId: ThreadId.make("t-1"),
            host: "github.com",
            repository: "Yarden-zamir/t3code",
            number: 10,
            watching: true,
          }),
        }),
      );
      expect(okWatch.status).toBe(200);
      expect(await okWatch.json()).toEqual({ watching: true });

      const unlinked = await handler(
        new Request("http://localhost/api/extension/watch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "pull-request",
            threadId: ThreadId.make("t-1"),
            host: "github.com",
            repository: "Yarden-zamir/t3code",
            number: 999,
            watching: true,
          }),
        }),
      );
      expect(unlinked.status).toBe(400);

      const settings = await handler(
        new Request("http://localhost/api/extension/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ showListBadges: false }),
        }),
      );
      expect(settings.status).toBe(200);
      const body = (await settings.json()) as {
        readonly settings: { readonly showListBadges: boolean };
      };
      expect(body.settings.showListBadges).toBe(false);
    } finally {
      await dispose();
    }
  });

  it("closes /api/extension/events when the extension session is revoked", async () => {
    let triggerRevoke: (() => void) | undefined;
    const revokedPromise = new Promise<void>((resolve) => {
      triggerRevoke = resolve;
    });
    const revoked = Deferred.makeUnsafe<void>();
    void revokedPromise.then(() => Deferred.doneUnsafe(revoked, Exit.void));
    const { handler, dispose } = makeTestApp([AuthExtensionReadScope], {
      sessionRevoked: revoked,
      eventStream: Stream.concat(Stream.make({ type: "threadsChanged" as const }), Stream.never),
    });
    try {
      const response = await handler(new Request("http://localhost/api/extension/events"));
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let seenEvent = false;
      for (let i = 0; i < 4 && !seenEvent; i += 1) {
        const chunk = await reader.read();
        expect(chunk.done).toBe(false);
        if (decoder.decode(chunk.value).includes('"type":"threadsChanged"')) {
          seenEvent = true;
        }
      }
      expect(seenEvent).toBe(true);

      triggerRevoke?.();
      let closed = false;
      for (let i = 0; i < 4 && !closed; i += 1) {
        const chunk = await reader.read();
        if (chunk.done) closed = true;
      }
      expect(closed).toBe(true);
    } finally {
      await dispose();
    }
  });
});
