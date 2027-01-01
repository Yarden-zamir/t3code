import {
  AuthBrowserExtensionScopes,
  AuthExtensionReadScope,
  AuthExtensionSettingsScope,
  AuthExtensionWatchScope,
} from "@t3tools/contracts/auth";
import { expect, it } from "vite-plus/test";

it("a browser extension token never gets a scope of T3 itself", () => {
  expect([...AuthBrowserExtensionScopes].toSorted()).toEqual(
    [AuthExtensionReadScope, AuthExtensionSettingsScope, AuthExtensionWatchScope].toSorted(),
  );
});
