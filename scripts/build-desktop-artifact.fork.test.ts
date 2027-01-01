import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { createBuildConfig, renderMacSelfSignedEntitlements } from "./build-desktop-artifact.ts";

it.layer(NodeServices.layer)("self-signed Mac app", (it) => {
  it.effect("has its own entitlements, without the ones that need an Apple team", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig("mac", "dmg", "0.0.33", true, false, undefined, {
        entitlementsPath: "/tmp/entitlements.mac.plist",
      });
      const mac = config.mac as Record<string, unknown>;
      assert.equal(mac.entitlements, "/tmp/entitlements.mac.plist");
      assert.notProperty(mac, "provisioningProfile");

      const entitlements = renderMacSelfSignedEntitlements();
      assert.match(entitlements, /<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/u);
      assert.match(
        entitlements,
        /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/u,
      );
      assert.notInclude(entitlements, "com.apple.developer.team-identifier");
      assert.notInclude(entitlements, "com.apple.application-identifier");
    }),
  );
});
