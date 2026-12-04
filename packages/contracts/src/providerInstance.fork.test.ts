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
    const image = { kind: "image", mimeType: "image/svg+xml", data: "PHN2Zy8+" };
    expect(decode({ driver: "claudeAgent", customIcon: image }).customIcon).toEqual(image);
  });

  it("fails an image icon that is too big, has a data: prefix or another type", () => {
    const withImage = (icon: object) => () => decode({ driver: "claudeAgent", customIcon: icon });
    const icon = { kind: "image", mimeType: "image/png" };
    expect(withImage({ ...icon, data: "A".repeat(21_852) })).toThrow("larger than 16 KB");
    expect(withImage({ ...icon, data: "data:image/png;base64,AAAA" })).toThrow("without a data:");
    expect(withImage({ ...icon, mimeType: "image/gif", data: "AAAA" })).toThrow();
  });

  it("decodes an icon kind of a newer build to null instead of failing the settings", () => {
    const config = decode({
      driver: "claudeAgent",
      displayName: "Claude Work",
      customIcon: { kind: "sticker", url: "https://example.test/a.png" },
    });
    expect(config.displayName).toBe("Claude Work");
    expect(config.customIcon).toBeNull();
  });
});
