import {
  AuthAccessReadScope,
  AuthBrowserExtensionScopes,
  AuthExtensionReadScope,
  AuthExtensionSettingsScope,
  AuthExtensionWatchScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { FORK_WS_METHODS } from "@t3tools/contracts/forkRpc";
import { expect, it } from "vite-plus/test";

import { RPC_REQUIRED_SCOPES } from "../../auth/RpcAuthorization.ts";

it("a browser extension token never gets a scope of T3 itself", () => {
  expect([...AuthBrowserExtensionScopes].toSorted()).toEqual(
    [AuthExtensionReadScope, AuthExtensionSettingsScope, AuthExtensionWatchScope].toSorted(),
  );
});

it.each([
  ["extensionListAttached", AuthAccessReadScope],
  ["extensionSubscribeAttached", AuthAccessReadScope],
  ["extensionUpdateSettings", AuthSettingsWriteScope],
] as const)("%s needs %s", (method, scope) => {
  expect(RPC_REQUIRED_SCOPES[FORK_WS_METHODS[method]]).toBe(scope);
});
