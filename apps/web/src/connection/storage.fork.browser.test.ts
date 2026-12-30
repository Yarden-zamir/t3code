import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  CredentialStore,
  ProfileStore,
} from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { desktopLocalConnectionId } from "./desktopLocal";
import * as ConnectionStorage from "./storage";

/** The storage of one more browser window: its own locks, the same database. */
const openWindow = Layer.build(ConnectionStorage.layer);

describe("saved machines in two windows", () => {
  it.effect("a removal survives a change that another window makes at the same time", () =>
    Effect.gen(function* () {
      const first = yield* openWindow;
      const second = yield* openWindow;
      const removals = Context.get(first, Persistence.ConnectionRegistrationStore);
      const pins = Context.get(second, Persistence.ConnectionRegistrationStore);
      const targets = Context.get(second, Persistence.ConnectionTargetStore);
      const [a, b] = [EnvironmentId.make("removed"), EnvironmentId.make("pinned")];
      const connectionId = "removed-connection";
      const target = new BearerConnectionTarget({
        environmentId: a,
        label: "Removed",
        connectionId,
      });
      const registration = new BearerConnectionRegistration({
        target,
        profile: new BearerConnectionProfile({
          connectionId,
          environmentId: a,
          label: "Removed",
          httpBaseUrl: "https://removed.example",
          wsBaseUrl: "wss://removed.example",
        }),
        credential: new BearerConnectionCredential({ token: "secret" }),
      });
      for (const _round of Array.from({ length: 5 })) {
        yield* removals.register(registration, [target]);
        expect(yield* targets.list).toEqual([target]);
        yield* Effect.all([removals.remove(a), pins.setPinned(b, true)], {
          concurrency: "unbounded",
        });
        expect((yield* targets.list).map((saved) => saved.environmentId)).toEqual([]);
        expect((yield* Context.get(first, Persistence.ConnectionTargetStore).list).length).toBe(0);
        yield* targets.list;
        expect(yield* targets.listPinned).toEqual([b]);
        yield* pins.setPinned(b, false);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("late changes of another window do not bring a removed machine back", () =>
    Effect.gen(function* () {
      const first = yield* openWindow;
      const second = yield* openWindow;
      const environmentId = EnvironmentId.make("environment:late");
      const connectionId = `bearer:${environmentId}:https://late.example`;
      const target = new BearerConnectionTarget({ environmentId, label: "Late", connectionId });
      const profile = new BearerConnectionProfile({
        connectionId,
        environmentId,
        label: "Late",
        httpBaseUrl: "https://late.example",
        wsBaseUrl: "wss://late.example",
      });
      const credential = new BearerConnectionCredential({ token: "secret" });
      const registration = new BearerConnectionRegistration({ target, profile, credential });
      const removals = Context.get(first, Persistence.ConnectionRegistrationStore);
      const late = Context.get(second, Persistence.ConnectionRegistrationStore);
      yield* removals.register(registration, [target]);
      yield* removals.remove(environmentId);

      const renamed = new BearerConnectionTarget({ environmentId, label: "New", connectionId });
      yield* late.setRoutes(environmentId, [renamed], [target]);
      yield* Context.get(second, ProfileStore.ConnectionProfileStore).put(profile);
      yield* Context.get(second, CredentialStore.ConnectionCredentialStore).put(
        connectionId,
        credential,
      );

      // A third window reads only what is stored.
      const third = yield* openWindow;
      const targets = Context.get(third, Persistence.ConnectionTargetStore);
      expect(yield* targets.list).toEqual([]);
      expect(
        yield* Context.get(third, ProfileStore.ConnectionProfileStore).get(connectionId),
      ).toEqual(Option.none());
      const credentials = Context.get(third, CredentialStore.ConnectionCredentialStore);
      expect(yield* credentials.get(connectionId)).toEqual(Option.none());

      yield* late.register(registration, [target]);
      const fourth = yield* openWindow;
      expect(
        yield* Context.get(fourth, ProfileStore.ConnectionProfileStore).get(connectionId),
      ).toEqual(Option.some(profile));
      expect(
        yield* Context.get(fourth, CredentialStore.ConnectionCredentialStore).get(connectionId),
      ).toEqual(Option.some(credential));
      expect(yield* targets.list).toEqual([target]);
      yield* late.setRoutes(environmentId, [renamed], [target]);
      expect(yield* targets.list).toEqual([renamed]);
      yield* late.remove(environmentId);

      // A backend on this computer keeps its credential without a saved machine.
      const local = Context.get(second, CredentialStore.ConnectionCredentialStore);
      yield* local.put(desktopLocalConnectionId("wsl"), credential);
      expect(yield* local.get(desktopLocalConnectionId("wsl"))).toEqual(Option.some(credential));
      yield* local.remove(desktopLocalConnectionId("wsl"));
    }).pipe(Effect.scoped),
  );
});
