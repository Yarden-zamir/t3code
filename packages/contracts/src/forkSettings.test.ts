import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  allowsBackgroundNetwork,
  BackgroundNetworkContact,
  backgroundNetworkMainSwitch,
  backgroundNetworkOverridesWith,
  blocksAllBackgroundNetwork,
  RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES,
  moveLegacyForkClientSettingKeys,
  moveLegacySidebarOwnerFilter,
} from "./forkSettings.ts";
import { ClientSettingsSchema, ServerSettings } from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);

describe("moveLegacySidebarOwnerFilter", () => {
  it.each([
    {
      name: "moves owners into an owner filter, with null as the empty string",
      stored: { sidebarOwnerFilter: { operator: "is_not", owners: ["qlik-trial", null] } },
      moved: {
        sidebarFilters: [{ field: "owner", operator: "is_not", values: ["qlik-trial", ""] }],
      },
    },
    {
      name: "drops a filter without owners",
      stored: { sidebarOwnerFilter: { operator: "is", owners: [] }, wordWrap: false },
      moved: { wordWrap: false },
    },
    {
      name: "drops a malformed filter",
      stored: { sidebarOwnerFilter: { operator: "contains", owners: ["a"] } },
      moved: {},
    },
    {
      name: "keeps a value under the new key",
      stored: { sidebarOwnerFilter: { owners: ["a"] }, sidebarFilters: [] },
      moved: { sidebarFilters: [] },
    },
  ])("$name", ({ stored, moved }) => {
    expect(moveLegacySidebarOwnerFilter(stored)).toEqual(moved);
    expect(decodeClientSettings(moved)).not.toHaveProperty("sidebarOwnerFilter");
  });

  it("returns null without the old key, so a caller writes only after a move", () => {
    expect(moveLegacySidebarOwnerFilter({ sidebarFilters: [] })).toBeNull();
    expect(moveLegacyForkClientSettingKeys({ wordWrap: true })).toBeNull();
  });

  it("moves the sidebar tab keys and the owner filter in one pass", () => {
    expect(
      moveLegacyForkClientSettingKeys({
        sidebarGroupsEnabled: true,
        sidebarOwnerFilter: { owners: ["a"] },
      }),
    ).toEqual({
      sidebarTabsEnabled: true,
      sidebarFilters: [{ field: "owner", operator: "is", values: ["a"] }],
    });
  });
});

describe("ClientSettings removed fork settings", () => {
  it("decodes saved settings that still hold a removed key, and drops the key", () => {
    const settings = decodeClientSettings({ richContextMenu: false });
    expect(settings).not.toHaveProperty("richContextMenu");
    expect(encodeClientSettings(settings)).not.toHaveProperty("richContextMenu");
  });
});

describe("background network guard", () => {
  const allowAll = { blockBackgroundNetwork: false, backgroundNetworkOverrides: {} } as const;

  it("blocks a kind that a managed policy turns off, even when the user allows it", () => {
    const policy = {
      organization: "Example Corp",
      limits: { telemetry: false, connect: false, updates: { mode: "off" as const } },
    };
    const allowed = (contact: Parameters<typeof allowsBackgroundNetwork>[1]) =>
      allowsBackgroundNetwork(
        { ...allowAll, backgroundNetworkOverrides: { [contact]: "allow" } },
        contact,
        policy,
      );
    expect((["telemetry", "appUpdates", "connect"] as const).map(allowed)).toEqual([
      false,
      false,
      false,
    ]);
    expect(allowed("providerUpdates")).toBe(true);
    expect(allowed("kitshn")).toBe(true);
  });

  it("blocks T3 Connect when the policy leaves out remote clients", () => {
    const policy = { organization: "Example Corp", limits: { clients: ["desktop" as const] } };
    const connectAllowed = {
      ...allowAll,
      backgroundNetworkOverrides: { connect: "allow" as const },
    };
    expect(allowsBackgroundNetwork(connectAllowed, "connect", policy)).toBe(false);
    expect(allowsBackgroundNetwork(allowAll, "telemetry", policy)).toBe(true);
  });

  it("keeps an override only while it differs from the main switch", () => {
    const blockAll = { blockBackgroundNetwork: true, backgroundNetworkOverrides: {} } as const;
    const kitshnAllowed = backgroundNetworkOverridesWith(blockAll, "kitshn", false);
    expect(kitshnAllowed).toEqual({ kitshn: "allow" });
    expect(
      allowsBackgroundNetwork(
        { ...blockAll, backgroundNetworkOverrides: kitshnAllowed },
        "kitshn",
        undefined,
      ),
    ).toBe(true);
    expect(
      backgroundNetworkOverridesWith(
        { ...blockAll, backgroundNetworkOverrides: kitshnAllowed },
        "kitshn",
        true,
      ),
    ).toEqual({});
  });
});

describe("background network main switch", () => {
  const recommended = (settings: Parameters<typeof allowsBackgroundNetwork>[0]) =>
    BackgroundNetworkContact.literals.filter((contact) =>
      allowsBackgroundNetwork(settings, contact, undefined),
    );

  it("allows updates and kitshn by default, and blocks telemetry and T3 Connect", () => {
    const defaults = decodeServerSettings({});
    expect(recommended(defaults)).toEqual(["appUpdates", "providerUpdates", "kitshn"]);
    expect(blocksAllBackgroundNetwork(defaults)).toBe(false);
  });

  it("blocks every kind when on and goes back to the recommended kinds when off", () => {
    const blockAll = backgroundNetworkMainSwitch(true);
    expect(blockAll).toEqual({ blockBackgroundNetwork: true, backgroundNetworkOverrides: {} });
    expect(blocksAllBackgroundNetwork(blockAll)).toBe(true);
    expect(backgroundNetworkMainSwitch(false)).toEqual({
      blockBackgroundNetwork: true,
      backgroundNetworkOverrides: RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES,
    });
  });
});
