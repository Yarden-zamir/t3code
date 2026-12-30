/**
 * Fork: the commands of a mobile app that read and change the per-origin request headers, for
 * example a Cloudflare Access service token.
 */
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";

import { type RequestHeader, RequestHeaderStore } from "../connection/requestHeaders.ts";
import { createRuntimeCommand } from "../state/runtime.ts";
import { noteAppTokenChange } from "./appTokenChanges.ts";

export function createRequestHeaderCommands<R, ER>(
  runtime: Atom.AtomRuntime<RequestHeaderStore | R, ER>,
  app: string,
) {
  return {
    readRequestHeaders: createRuntimeCommand(runtime, {
      label: `${app}:connection:read-request-headers`,
      execute: (origin: string) =>
        RequestHeaderStore.pipe(Effect.flatMap((store) => store.get(origin))),
    }),
    saveRequestHeaders: createRuntimeCommand(runtime, {
      label: `${app}:connection:save-request-headers`,
      concurrency: {
        mode: "serial",
        key: (input: { readonly origin: string }) => input.origin,
      },
      execute: (input: {
        readonly origin: string;
        readonly headers: ReadonlyArray<RequestHeader>;
      }) =>
        RequestHeaderStore.pipe(
          Effect.tap(() => Effect.sync(noteAppTokenChange)),
          Effect.flatMap((store) => store.set(input.origin, input.headers)),
        ),
    }),
    /**
     * Moves the headers of `from` to `to` after an environment's address changes, so its token is
     * neither stranded nor lost. Headers already saved for `to` win. `keepFrom` leaves `from` alone
     * while another saved environment uses it. Headers never move from `https:` to `http:`: false
     * says that they stayed at the old address.
     */
    moveRequestHeaders: createRuntimeCommand(runtime, {
      label: `${app}:connection:move-request-headers`,
      concurrency: { mode: "serial", key: () => "request-headers" },
      execute: (input: {
        readonly from: string;
        readonly to: string;
        readonly keepFrom: boolean;
      }) =>
        RequestHeaderStore.pipe(
          Effect.tap(() => Effect.sync(noteAppTokenChange)),
          Effect.flatMap((store) =>
            Effect.gen(function* () {
              const moved = yield* store.get(input.from);
              if (moved.length === 0) return true;
              if (input.from.startsWith("https:") && !input.to.startsWith("https:")) return false;
              if ((yield* store.get(input.to)).length === 0) yield* store.set(input.to, moved);
              if (!input.keepFrom) yield* store.set(input.from, []);
              return true;
            }),
          ),
        ),
    }),
  };
}
