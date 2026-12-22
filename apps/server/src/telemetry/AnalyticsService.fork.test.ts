import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AnalyticsService from "./AnalyticsService.ts";

const decodeSentBatch = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ batch: Schema.Array(Schema.Struct({ event: Schema.String })) }),
  ),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AnalyticsService test", (it) => {
  it.effect(
    "sends nothing while background network contact is blocked, until telemetry is allowed",
    () =>
      Effect.gen(function* () {
        const events: Array<string> = [];
        const client = HttpClient.make((request) =>
          Effect.gen(function* () {
            if (request.body._tag === "Uint8Array") {
              const { batch } = yield* decodeSentBatch(
                new TextDecoder().decode(request.body.body),
              ).pipe(Effect.orDie);
              events.push(...batch.map(({ event }) => event));
            }
            return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
          }),
        );
        yield* Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.record("test.blocked");
          yield* analytics.flush;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* settings.updateSettings({ backgroundNetworkOverrides: { telemetry: "allow" } });
          yield* analytics.record("test.allowed");
          yield* analytics.flush;
        }).pipe(
          Effect.provide(
            AnalyticsService.layer.pipe(
              Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-telemetry-" })),
              Layer.provideMerge(ServerSettings.layerTest({ blockBackgroundNetwork: true })),
              Layer.provide(
                Layer.mergeAll(
                  ConfigProvider.layer(
                    ConfigProvider.fromUnknown({
                      T3CODE_TELEMETRY_ENABLED: true,
                      T3CODE_TELEMETRY_KEY: "phc_test_key",
                      T3CODE_TELEMETRY_HOST: "http://localhost",
                    }),
                  ),
                  Layer.succeed(HttpClient.HttpClient, client),
                  ManagedPolicy.layerTest(),
                ),
              ),
            ),
          ),
        );
        assert.deepEqual(events, ["test.allowed"]);
      }),
  );
});
