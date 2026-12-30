import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { requiredScopesForSaveForAll } from "@t3tools/contracts/forkSaveForAll";
import { RpcScopeAuthorization, WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "./RpcAuthorization.ts";

describe("RPC authorization scopes fork", () => {
  it("requires only orchestration reads to read the fork changelog", () => {
    for (const method of [
      WS_METHODS.forkChangelogListReleases,
      WS_METHODS.forkChangelogReleaseChanges,
      WS_METHODS.forkChangelogUpstreamPending,
    ]) {
      expect(RpcAuthorization.requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
  });

  it("requires source control writes to prepare the new worktree of a terminal draft", () => {
    expect(RpcAuthorization.requiredScopeForRpcMethod(WS_METHODS.vcsPrepareDraftWorktree)).toBe(
      RpcAuthorization.requiredScopeForRpcMethod(WS_METHODS.vcsCreateWorktree),
    );
    expect(RpcAuthorization.requiredScopeForRpcMethod(WS_METHODS.vcsPrepareDraftWorktree)).toBe(
      AuthSourceControlWriteScope,
    );
  });
});

const method = WS_METHODS.terminalMoveToThread;
const group = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, typeof method> =>
      tag !== method,
  ),
);

// The move creates a thread, so a connection that can only operate terminals must not use it.
it.effect.each([
  {
    scopes: [AuthOrchestrationReadScope, AuthTerminalOperateScope],
    missing: AuthOrchestrationOperateScope,
  },
  {
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    missing: AuthTerminalOperateScope,
  },
])("rejects moving a terminal to a thread without $missing", ({ scopes, missing }) =>
  Effect.gen(function* () {
    const handled: Array<string> = [];
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(method, () =>
            Effect.sync(() => handled.push("move")).pipe(Effect.as({})),
          ),
          RpcAuthorization.layer(scopes),
        ),
      ),
    );

    const failure = yield* client[method]({
      threadId: ThreadId.make("thread:source"),
      terminalId: "term-2",
      newThreadId: ThreadId.make("thread:new"),
    }).pipe(Effect.flip);
    expect(failure).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: missing,
    });
    expect(handled).toEqual([]);
  }).pipe(Effect.scoped),
);

const recreateMethod = WS_METHODS.threadRecreateWorktree;
const recreateGroup = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, typeof recreateMethod> =>
      tag !== recreateMethod,
  ),
);

// The recreate rebinds the thread and resends its message, so a worktree grant alone is not enough.
it.effect.each([
  {
    scopes: [AuthOrchestrationReadScope, AuthSourceControlWriteScope],
    missing: AuthOrchestrationOperateScope,
  },
  {
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    missing: AuthSourceControlWriteScope,
  },
])("rejects recreating a lost worktree without $missing", ({ scopes, missing }) =>
  Effect.gen(function* () {
    const handled: Array<string> = [];
    const client = yield* RpcTest.makeClient(recreateGroup).pipe(
      Effect.provide(
        Layer.mergeAll(
          recreateGroup.toLayerHandler(recreateMethod, () =>
            Effect.sync(() => handled.push("recreate")).pipe(Effect.as({} as never)),
          ),
          RpcAuthorization.layer(scopes),
        ),
      ),
    );

    const failure = yield* client[recreateMethod]({
      threadId: ThreadId.make("thread:lost"),
      runId: RunId.make("run:failed"),
      creationSource: "web",
    }).pipe(Effect.flip);
    expect(failure).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: missing,
    });
    expect(handled).toEqual([]);
  }).pipe(Effect.scoped),
);

const accountMethods = [
  WS_METHODS.accountsInspect,
  WS_METHODS.accountsAdd,
  WS_METHODS.accountsShare,
  WS_METHODS.accountsEdit,
] as const;

// Accounts are provider instances and their groups are a setting: neither scope alone is enough.
it.effect.each([
  {
    scopes: [AuthOrchestrationReadScope, AuthProvidersManageScope],
    missing: AuthSettingsWriteScope,
  },
  {
    scopes: [AuthOrchestrationReadScope, AuthSettingsWriteScope],
    missing: AuthProvidersManageScope,
  },
  { scopes: [AuthOrchestrationOperateScope], missing: AuthProvidersManageScope },
])("rejects a change of accounts without $missing", ({ scopes, missing }) =>
  Effect.gen(function* () {
    const refused = Effect.fail("handled" as const);
    const layer = RpcAuthorization.layer(scopes);
    const authorize = yield* Effect.provide(RpcScopeAuthorization, layer);
    for (const method of accountMethods) {
      const error = yield* Effect.flip(
        authorize(refused as never, { rpc: { _tag: method }, payload: {} } as never),
      );
      expect(error).toMatchObject({ requiredPermission: missing });
    }
  }),
);

const saveMethod = WS_METHODS.machineMapSaveForAll;
const saveGroup = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, typeof saveMethod> =>
      tag !== saveMethod,
  ),
);

// The command writes settings like `server.updateSettings`, so it must not be a way around it.
it.effect.each([
  {
    scopes: [AuthSettingsWriteScope],
    input: { patch: { autoUpdateProviders: true } },
    missing: AuthProvidersManageScope,
  },
  {
    scopes: [AuthProvidersManageScope],
    input: { patch: { autoUpdateProviders: true }, client: { sidebarTabsEnabled: true } },
    missing: AuthSettingsWriteScope,
  },
  { scopes: [AuthOrchestrationReadScope], input: { client: {} }, missing: AuthSettingsWriteScope },
  {
    scopes: [AuthSettingsWriteScope],
    input: {
      retry: {
        values: { server: { autoUpdateProviders: true }, client: {} },
        replaces: { server: {}, client: {} },
      },
    },
    missing: AuthProvidersManageScope,
  },
])("rejects a save for all machines without $missing", ({ scopes, input, missing }) =>
  Effect.gen(function* () {
    const handled: Array<string> = [];
    const client = yield* RpcTest.makeClient(saveGroup).pipe(
      Effect.provide(
        Layer.mergeAll(
          saveGroup.toLayerHandler(saveMethod, () =>
            Effect.sync(() => handled.push("save")).pipe(Effect.as({} as never)),
          ),
          RpcAuthorization.layer(scopes),
        ),
      ),
    );
    const failure = yield* client[saveMethod](input).pipe(Effect.flip);
    expect(failure).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: missing,
    });
    expect(handled).toEqual([]);
  }).pipe(Effect.scoped),
);

it("a form of a save for all machines without a rule is refused", () => {
  expect(() => requiredScopesForSaveForAll({ later: { autoUpdateProviders: true } })).toThrow(
    /later/u,
  );
});
