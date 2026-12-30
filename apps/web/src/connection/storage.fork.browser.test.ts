import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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
      const target = new BearerConnectionTarget({
        environmentId: a,
        label: "Removed",
        connectionId: "removed-connection",
      });
      for (const _round of Array.from({ length: 5 })) {
        yield* removals.setRoutes(a, [target]);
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
});
