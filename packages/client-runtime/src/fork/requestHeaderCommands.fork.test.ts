import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { type RequestHeader, RequestHeaderStore } from "../connection/requestHeaders.ts";
import { runAtomCommand } from "../state/runtime.ts";
import { createRequestHeaderCommands } from "./requestHeaderCommands.ts";

const headers = [{ name: "X-Gate", value: "made-up" }];

const move = (from: string, to: string) =>
  Effect.gen(function* () {
    const saved = new Map<string, ReadonlyArray<RequestHeader>>([[from, headers]]);
    const store = Layer.succeed(RequestHeaderStore, {
      get: (origin) => Effect.sync(() => saved.get(origin) ?? []),
      set: (origin, next) => Effect.sync(() => void saved.set(origin, next)),
    });
    const { moveRequestHeaders } = createRequestHeaderCommands(Atom.runtime(store), "test");
    const result = yield* Effect.promise(() =>
      runAtomCommand(AtomRegistry.make(), moveRequestHeaders, { from, to, keepFrom: false }),
    );
    return { result, from: saved.get(from) ?? [], to: saved.get(to) ?? [] };
  });

it.effect("moves headers with an address, but keeps them at an encrypted one", () =>
  Effect.gen(function* () {
    expect(yield* move("https://mac.test", "https://mac.example.com")).toMatchObject({
      result: { value: true },
      from: [],
      to: headers,
    });
    expect(yield* move("https://mac.test", "http://mac.test")).toMatchObject({
      result: { value: false },
      from: headers,
      to: [],
    });
  }),
);
