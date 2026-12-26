import { describe, expect, it } from "vite-plus/test";

import {
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  movedSettingsPath,
  searchSettings,
} from "./settingsSearch";

describe("searchSettings", () => {
  it("leads an old link to the account switch to its new page", () => {
    expect(movedSettingsPath("/settings/threads", "instance-rollover")).toBe("/settings/accounts");
    expect(movedSettingsPath("/settings/threads", "text-generation")).toBeNull();
  });

  it.each(["kitshn", "machine map", "join"])("finds the kitshn settings for %s", (query) => {
    expect(searchSettings(query)).toContainEqual(
      expect.objectContaining({ id: "machine-map", to: "/settings/machines" }),
    );
    expect(getSettingsSearchTargetScope("machine-map")?.scope).toBeNull();
  });

  it("finds linked environments on a remote host without local maintenance access", () => {
    const availability = {
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      localEnvironmentDisabled: true,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    };
    const results = (hasPeerLinkHost: boolean) =>
      searchSettings(
        "linked environments",
        filterAvailableSettingsSearchItems({ ...availability, hasPeerLinkHost }),
      );
    expect(results(false).map((item) => item.id)).not.toContain("linked-environments");
    expect(results(true)).toContainEqual(
      expect.objectContaining({
        id: "linked-environments",
        to: "/settings/connections",
        targetId: "linked-environments",
      }),
    );
  });

  it("offers side chats in side chats only with a machine that has it, and says so at the target", () => {
    const availability = {
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: true,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    };
    const ids = (hasNestedSideChatsEnvironment: boolean) =>
      searchSettings(
        "side chats in side chats",
        filterAvailableSettingsSearchItems({ ...availability, hasNestedSideChatsEnvironment }),
      ).map((item) => item.id);
    expect(ids(false)).not.toContain("nested-side-chats");
    expect(ids(true)).toContain("nested-side-chats");
    // The route offers a supporting machine when the selected ones do not all have it.
    expect(getSettingsSearchTargetScope("nested-side-chats")).toMatchObject({
      nestedSideChatsOnly: true,
    });
  });
});
