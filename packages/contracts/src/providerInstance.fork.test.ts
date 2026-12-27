import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  providerTypeIcon,
  providerTypeKey,
  ReceivedProviderSnapshotIcon,
  withProviderTypeIcon,
} from "./forkProviderTypeIcons.ts";
import { ReceivedProviderInstanceIcon } from "./projectIcon.ts";
import { ProviderInstanceConfig } from "./providerInstance.ts";
import { ServerSettings, ServerSettingsPatch } from "./settings.ts";

const decode = Schema.decodeUnknownSync(ProviderInstanceConfig);
const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const decodePatch = Schema.decodeUnknownSync(ServerSettingsPatch);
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

  const sticker = { kind: "sticker", url: "https://example.test/a.png" };

  it("never fails the settings: skips a damaged icon and keeps a newer one for storing", () => {
    const stored = {
      claudeAgent: emoji,
      codex: sticker,
      pi: { kind: "emoji" },
      ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`agent-${index}`, emoji])),
    };
    const { providerTypeIcons } = decodeSettings({ providerTypeIcons: stored });
    expect(providerTypeIcons).toEqual(stored);
    expect(providerTypeIcon(providerTypeIcons, "claudeAgent")).toEqual(emoji);
    expect(providerTypeIcon(providerTypeIcons, "codex")).toBeNull();
    expect(providerTypeIcon(providerTypeIcons, "pi")).toBeNull();
    expect(decodeSettings({ providerTypeIcons: "broken" }).providerTypeIcons).toEqual({});
  });

  it("changes one icon, keeps a newer one and drops a damaged one", () => {
    const icons = { claudeAgent: emoji, codex: sticker, pi: { kind: "emoji" } };
    const next = withProviderTypeIcon(icons, "cursor", emoji);
    expect(next).toEqual({ claudeAgent: emoji, codex: sticker, cursor: emoji });
    expect(withProviderTypeIcon(next, "claudeAgent", null)).toEqual({
      codex: sticker,
      cursor: emoji,
    });
  });

  it("refuses a new write with a damaged icon, an image over 4 KB or more than 16 kinds", () => {
    const write = (providerTypeIcons: object) => () => decodePatch({ providerTypeIcons });
    const image = (bytes: number) => ({
      pi: { kind: "image", mimeType: "image/png", data: btoa("x".repeat(bytes)) },
    });
    expect(write({ codex: sticker, ...image(4096) })).not.toThrow();
    expect(write(image(4097))).toThrow("larger than 4 KB");
    const broken = { kind: "image", mimeType: "image/png", data: "AAAAA" };
    expect(write({ pi: broken })).toThrow("damaged");
    expect(providerTypeIcon({ pi: broken }, "pi")).toBeNull();
    // The icon of an account that is stored today still loads.
    expect(decode({ driver: "pi", customIcon: broken }).customIcon).toEqual(broken);
    expect(write({ pi: { kind: "emoji" } })).toThrow("damaged");
    const kinds = Array.from({ length: 17 }, (_, index) => [`agent-${index}`, emoji]);
    expect(write(Object.fromEntries(kinds))).toThrow();
    expect(write(Object.fromEntries(kinds.slice(1)))).not.toThrow();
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
});
