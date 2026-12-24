import {
  AuthAccessReadScope,
  AuthBrowserExtensionScopes,
  AuthExtensionReadScope,
  AuthExtensionSettingsScope,
  AuthExtensionWatchScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import { FORK_WS_METHODS } from "@t3tools/contracts/forkRpc";
import { describe, expect, it } from "vite-plus/test";

import { RPC_REQUIRED_SCOPES } from "../../auth/RpcAuthorization.ts";

describe("browser extension auth scope boundaries", () => {
  it("never grants orchestration, filesystem, terminal, or settings scopes to extension-only sessions", () => {
    const extensionSession = {
      authenticated: true,
      scopes: [],
      permissions: [...AuthBrowserExtensionScopes],
    };

    expect(sessionGrantsScope(extensionSession, AuthExtensionReadScope)).toBe(true);
    expect(sessionGrantsScope(extensionSession, AuthExtensionWatchScope)).toBe(true);
    expect(sessionGrantsScope(extensionSession, AuthExtensionSettingsScope)).toBe(true);

    // Must never leak broad T3 scopes to an extension token.
    expect(sessionGrantsScope(extensionSession, AuthOrchestrationReadScope)).toBe(false);
    expect(sessionGrantsScope(extensionSession, AuthOrchestrationOperateScope)).toBe(false);
    expect(sessionGrantsScope(extensionSession, AuthSettingsWriteScope)).toBe(false);
    expect(sessionGrantsScope(extensionSession, AuthFilesystemReadScope)).toBe(false);
    expect(sessionGrantsScope(extensionSession, AuthTerminalOperateScope)).toBe(false);
  });

  it("keeps read-only extension tokens separate from watch and settings scopes", () => {
    const readOnlyExtension = {
      authenticated: true,
      scopes: [],
      permissions: [AuthExtensionReadScope],
    };

    expect(sessionGrantsScope(readOnlyExtension, AuthExtensionReadScope)).toBe(true);
    expect(sessionGrantsScope(readOnlyExtension, AuthExtensionWatchScope)).toBe(false);
    expect(sessionGrantsScope(readOnlyExtension, AuthExtensionSettingsScope)).toBe(false);
  });

  it("guards extension management RPCs behind access:read and settings:write", () => {
    expect(RPC_REQUIRED_SCOPES[FORK_WS_METHODS.extensionListAttached]).toBe(AuthAccessReadScope);
    expect(RPC_REQUIRED_SCOPES[FORK_WS_METHODS.extensionSubscribeAttached]).toBe(
      AuthAccessReadScope,
    );
    expect(RPC_REQUIRED_SCOPES[FORK_WS_METHODS.extensionUpdateSettings]).toBe(
      AuthSettingsWriteScope,
    );
  });
});
