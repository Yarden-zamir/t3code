import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ProviderInstanceConfig } from "./providerInstance.ts";

const decode = Schema.decodeUnknownSync(ProviderInstanceConfig);

describe("ProviderInstanceConfig customIcon (fork)", () => {
  it("keeps a known icon and stays optional", () => {
    expect(decode({ driver: "claudeAgent" }).customIcon).toBeUndefined();
    expect(
      decode({ driver: "claudeAgent", customIcon: { kind: "emoji", emoji: "💼" } }).customIcon,
    ).toEqual({ kind: "emoji", emoji: "💼" });
  });

  it("decodes an icon kind of a newer build to null instead of failing the settings", () => {
    const config = decode({
      driver: "claudeAgent",
      displayName: "Claude Work",
      customIcon: { kind: "image", url: "https://example.test/a.png" },
    });
    expect(config.displayName).toBe("Claude Work");
    expect(config.customIcon).toBeNull();
  });
});
