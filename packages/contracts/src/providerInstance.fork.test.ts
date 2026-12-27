import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  preferOwnProviderIcon,
  ProviderTypeIcons,
  providerTypeKey,
  ReceivedProviderSnapshotIcon,
} from "./forkProviderTypeIcons.ts";
import { ReceivedProviderInstanceIcon } from "./projectIcon.ts";
import { ProviderInstanceConfig } from "./providerInstance.ts";

const decode = Schema.decodeUnknownSync(ProviderInstanceConfig);
const decodeTypeIcons = Schema.decodeUnknownSync(ProviderTypeIcons);
const encodeTypeIcons = Schema.encodeSync(ProviderTypeIcons);
const decodeSnapshotIcon = Schema.decodeUnknownSync(ReceivedProviderSnapshotIcon);
// The schema that clients before `providerTypeIcons` use for the snapshot.
const decodeOldSnapshotIcon = Schema.decodeUnknownSync(ReceivedProviderInstanceIcon);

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

describe("providerTypeIcons (fork)", () => {
  const emoji = { kind: "emoji", emoji: "💼" } as const;

  it("leaves out an icon kind of a newer build, and the settings can be saved again", () => {
    const icons = decodeTypeIcons({
      claudeAgent: emoji,
      codex: { kind: "sticker", url: "https://example.test/a.png" },
    });
    expect(icons).toEqual({ claudeAgent: emoji });
    expect(encodeTypeIcons(icons)).toEqual({ claudeAgent: emoji });
  });

  it("refuses an image that is too big", () => {
    const image = { kind: "image", mimeType: "image/png", data: "A".repeat(21_852) };
    expect(() => decodeTypeIcons({ pi: image })).toThrow("16 KB");
  });

  it("names the agent of an ACP instance, and no kind for an own command", () => {
    const acp = (config?: object) => providerTypeKey({ driver: "acpRegistry", config });
    expect(providerTypeKey({ driver: "claudeAgent" })).toBe("claudeAgent");
    expect(acp({ agentId: "github-copilot-cli" })).toBe("acpRegistry:github-copilot-cli");
    expect(acp({ agentId: "github-copilot-cli", source: "local" })).toBeNull();
    expect(acp()).toBeNull();
  });

  it("marks the icon of the kind for a new client, and an old client reads a plain icon", () => {
    const sent: unknown = { ...emoji, fromType: true };
    expect(decodeSnapshotIcon(sent)).toEqual(sent);
    expect(decodeOldSnapshotIcon(sent)).toEqual(emoji);
    expect(decodeSnapshotIcon({ kind: "sticker" })).toBeNull();
  });

  it("prefers the own icon when one account is on two machines", () => {
    const ofType = { ...emoji, fromType: true };
    expect(preferOwnProviderIcon(ofType, emoji)).toBe(emoji);
    expect(preferOwnProviderIcon(emoji, ofType)).toBe(emoji);
    expect(preferOwnProviderIcon(undefined, ofType)).toBe(ofType);
    expect(preferOwnProviderIcon(ofType, undefined)).toBe(ofType);
  });
});
