import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { createBuildConfig, renderMacSelfSignedEntitlements } from "./build-desktop-artifact.ts";

it.layer(NodeServices.layer)("build-desktop-artifact", (it) => {
  it.effect("signs a self-signed macOS build with entitlements and no provisioning profile", () =>
    Effect.gen(function* () {
      const selfSigned = yield* createBuildConfig("mac", "dmg", "0.0.33", true, false, undefined, {
        entitlementsPath: "/tmp/entitlements.mac.plist",
      });
      const selfSignedMac = selfSigned.mac as Record<string, unknown>;
      assert.equal(selfSignedMac.entitlements, "/tmp/entitlements.mac.plist");
      assert.notProperty(selfSignedMac, "provisioningProfile");
    }),
  );

  it("grants a self-signed macOS build the camera and microphone without Apple identifiers", () => {
    const selfSigned = renderMacSelfSignedEntitlements();
    assert.match(selfSigned, /<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/u);
    assert.match(selfSigned, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/u);
    assert.notInclude(selfSigned, "com.apple.developer.team-identifier");
    assert.notInclude(selfSigned, "com.apple.application-identifier");
  });
});
