import { expect, it } from "@effect/vitest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as KitshnConnection from "./KitshnConnection.ts";
import { withKitshnFlag } from "./kitshnTurnFlag.ts";

it.effect("tells every way to begin a turn whether kitshn is registered at that moment", () =>
  Effect.gen(function* () {
    let live = true;
    let status = "starting";
    const seen: Array<boolean | undefined> = [];
    const begin = (input: { readonly kitshn?: boolean }) =>
      Effect.sync(() => void seen.push(input.kitshn));
    const runtime = withKitshnFlag(
      {
        get providerSession() {
          return { status };
        },
        startTurn: begin,
        resumeTurn: begin,
        compactThread: begin,
      } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
      Option.some({
        current: Effect.sync(() => (live ? {} : null)),
      } as unknown as KitshnConnection.KitshnConnection["Service"]),
    );
    const input = {} as ProviderAdapter.ProviderAdapterTurnInput;
    yield* runtime.startTurn(input);
    yield* runtime.resumeTurn!(input as never);
    yield* runtime.compactThread!(input);
    live = false;
    yield* runtime.startTurn(input);
    expect(seen).toEqual([true, true, true, false]);
    status = "ready";
    expect(runtime.providerSession.status).toBe("ready");
  }),
);
