import {
  AuthBrowserExtensionScopes,
  AuthExtensionReadScope,
  AuthExtensionSettingsScope,
  AuthExtensionWatchScope,
} from "@t3tools/contracts/auth";
import { describe, expect, it } from "vite-plus/test";

import {
  buildPrefilledPairingLink,
  parsePrefilledPairingScopes,
  readPrefilledPairingAppPath,
  readPrefilledPairingIntent,
} from "./forkPairingLink.ts";

describe("forkPairingLink", () => {
  it("parses comma and space separated grant scopes and reports unknown tokens", () => {
    const result = parsePrefilledPairingScopes(
      "extension:read, extension:watch bogus:scope extension:read review:write",
    );
    expect(result.scopes).toEqual([AuthExtensionReadScope, AuthExtensionWatchScope]);
    expect(result.unknownScopes).toEqual(["bogus:scope", "review:write"]);
  });

  it("builds desktop and web prefilled pairing URLs and round-trips desktop deep links", () => {
    const desktopUrl = buildPrefilledPairingLink({
      label: "Work Chrome",
      scopes: [...AuthBrowserExtensionScopes],
      environmentId: "env-123",
    });
    expect(desktopUrl).toBe(
      "t3code://settings/access?createLink=1&label=Work+Chrome&scopes=extension%3Aread%2Cextension%3Awatch%2Cextension%3Asettings&machine=env-123",
    );

    const appPath = readPrefilledPairingAppPath(desktopUrl);
    expect(appPath).toBe(
      "/settings/access?createLink=1&label=Work+Chrome&scopes=extension%3Aread%2Cextension%3Awatch%2Cextension%3Asettings&machine=env-123",
    );

    const parsedParams = new URL(appPath!, "http://localhost").searchParams;
    const intent = readPrefilledPairingIntent({
      createLink: parsedParams.get("createLink"),
      label: parsedParams.get("label"),
      scopes: parsedParams.get("scopes"),
    });
    expect(intent).toEqual({
      label: "Work Chrome",
      scopes: [AuthExtensionReadScope, AuthExtensionWatchScope, AuthExtensionSettingsScope],
      unknownScopes: [],
    });

    const webUrl = buildPrefilledPairingLink({
      origin: "http://127.0.0.1:3773",
      label: "Mac Chrome",
      scopes: [AuthExtensionReadScope],
    });
    expect(webUrl).toBe(
      "http://127.0.0.1:3773/settings/access?createLink=1&label=Mac+Chrome&scopes=extension%3Aread",
    );
  });

  it("ignores unrelated deep links and accepts numeric createLink=1 from router search parsing", () => {
    expect(readPrefilledPairingAppPath("t3code://threads/env/thread")).toBeNull();
    expect(readPrefilledPairingAppPath("https://example.com/settings/access")).toBeNull();
    expect(readPrefilledPairingIntent({})).toBeNull();
    expect(readPrefilledPairingIntent({ createLink: 1 })).toEqual({
      label: null,
      scopes: [],
      unknownScopes: [],
    });
  });
});
