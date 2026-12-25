import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as Toolkit from "effect/ai/Toolkit";

import * as Environment from "../../environment/ServerEnvironment.ts";
import * as McpClientInput from "../../mcp/McpClientInput.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderAuthService from "../../provider/ProviderAuthService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as Settings from "../../serverSettings.ts";
import { accountError } from "./accountErrors.ts";
import * as Accounts from "./Accounts.ts";
import { accountsHandler, AccountsTool } from "./accountsTool.ts";

const AccountsToolkit = Toolkit.make(AccountsTool);
const accountsHandlers = McpToolAccess.toLayer(AccountsToolkit, { t3_accounts: accountsHandler });
const environmentId = EnvironmentId.make("environment:accounts");
const threadId = ThreadId.make("thread:accounts");
const claude = ProviderDriverKind.make("claudeAgent");
const second = ProviderInstanceId.make("claudeAgent_second");
const caller = ProviderInstanceId.make("codex");
const kiroDriver = ProviderDriverKind.make("kiro");
const kiro = ProviderInstanceId.make("kiro");
const offProvider = {
  enabled: false,
  installed: false,
  status: "disabled",
  auth: { status: "unknown" },
  models: [],
} as unknown as ServerProvider;

/** Calls the tool as a thread in `runtimeMode`; `answer` is what the person said to its request. */
const harness = (
  runtimeMode: "full-access" | "approval-required",
  options: { readonly signedOut?: Array<string>; readonly unreadable?: boolean } = {},
) => {
  const layer = McpToolAccess.HandlersLayer.layer(accountsHandlers).pipe(
    Layer.provideMerge(
      /* oxlint-disable t3code/no-mock-soup-in-tests -- the subject is the approval rule in front of these services */
      Layer.mergeAll(
        NodeServices.layer,
        Settings.layerTest({
          providerInstances: {
            [kiro]: { driver: kiroDriver, displayName: "Kiro", enabled: false },
            [second]: { driver: claude, displayName: "Second" },
          },
        }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:accounts",
          thread: { threadId, providerSessionId: "provider:accounts", providerInstanceId: caller },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed({ ...liveThreadShell(threadId), runtimeMode }),
        }),
        Layer.mock(Environment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId,
            label: "Test machine",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          logout: ({ instanceId }) =>
            Effect.sync(() => {
              options.signedOut?.push(instanceId);
              return { instanceId, phase: "idle" } as never;
            }),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            // Set up and off, never set up and off, and the shell of the terminal threads.
            { ...offProvider, instanceId: kiro, driver: kiroDriver, displayName: "Kiro" },
            { ...offProvider, instanceId: caller, driver: ProviderDriverKind.make("codex") },
            {
              ...offProvider,
              instanceId: TERMINAL_THREAD_INSTANCE_ID,
              driver: ProviderDriverKind.make("terminal"),
              enabled: true,
              installed: true,
              status: "ready",
            },
            {
              instanceId: second,
              driver: claude,
              displayName: "Second",
              enabled: true,
              installed: true,
              status: "ready",
              auth: { status: "authenticated", email: "second@example.com" },
              models: [],
            } as unknown as ServerProvider,
          ]),
        }),
        Layer.mock(Accounts.Accounts)({
          edit: () => Effect.void,
          sharing: Effect.suspend(() =>
            options.unreadable === true
              ? Effect.fail(accountError("failed", "No answer."))
              : Effect.succeed([]),
          ),
        }),
      ),
      /* oxlint-enable t3code/no-mock-soup-in-tests */
    ),
  );
  const call = (
    params: object,
    answer?: { readonly action: string; readonly state: string } | "can-ask",
  ) =>
    Effect.gen(function* () {
      const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
      const toolkit = yield* AccountsToolkit;
      const result = yield* toolkit.handle("t3_accounts", params as never).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((results) => results.at(-1)?.result as Record<string, unknown>),
        Effect.provideService(McpClientInput.McpClientInput, { request }),
        Effect.provideService(
          McpSchema.McpRequestContext,
          McpSchema.McpRequestContext.of({
            clientId: 1,
            protocolVersion: "2026-07-28",
            clientCapabilities: new McpSchema.ClientCapabilities(
              answer === undefined ? {} : { elicitation: {} },
            ),
            ...(typeof answer === "object"
              ? {
                  inputResponses: { account: { action: answer.action } },
                  requestState: answer.state,
                }
              : {}),
          }),
        ),
      );
      return { result, asked: yield* Ref.get(request) };
    });
  return { layer, call };
};

const accountsLeft = Effect.flatMap(Settings.ServerSettingsService, ({ getSettings }) =>
  Effect.map(getSettings, ({ providerInstances }) => Object.keys(providerInstances)),
);

it.effect("removes and signs out only after a person said yes to exactly that", () => {
  const signedOut: Array<string> = [];
  const { layer, call } = harness("full-access", { signedOut });
  return Effect.gen(function* () {
    const remove = { action: "remove", instanceId: second };
    // A client that cannot ask, one that asks, a no, and a yes to another question.
    expect((yield* call(remove)).result).toMatchObject({ code: "capability_denied" });
    const { asked } = yield* call(remove, "can-ask");
    expect(JSON.stringify(asked)).toContain("Test machine");
    const state = `remove ${second}`;
    for (const answer of [
      { action: "decline", state },
      { action: "accept", state: `sign_out ${second}` },
    ]) {
      expect((yield* call(remove, answer)).result).toMatchObject({ code: "capability_denied" });
    }
    expect(yield* accountsLeft).toEqual([kiro, second]);
    expect(signedOut).toEqual([]);

    yield* call(
      { action: "sign_out", instanceId: second },
      { action: "accept", state: `sign_out ${second}` },
    );
    expect(signedOut).toEqual([second]);
    yield* call(remove, { action: "accept", state });
    expect(yield* accountsLeft).toEqual([kiro]);
  }).pipe(Effect.provide(layer));
});

it.effect("reports a saved change as saved when the list after it cannot be read", () => {
  const { layer, call } = harness("full-access", { unreadable: true });
  return Effect.gen(function* () {
    const { result } = yield* call({ action: "rename", instanceId: second, name: "Other" });
    expect(result).toEqual({ readFailed: "No answer." });
  }).pipe(Effect.provide(layer));
});

it.effect("lets a thread below full access read, without addresses, and change nothing", () => {
  const { layer, call } = harness("approval-required");
  return Effect.gen(function* () {
    const { result } = yield* call({ action: "read" });
    expect(result).toEqual({
      switching: false,
      groups: [],
      ungrouped: [
        { instanceId: second, name: "Second", state: "ready" },
        { instanceId: kiro, name: "Kiro", state: "off" },
      ],
    });
    for (const action of ["add", "share", "rename", "move", "leave", "sign_out", "remove"]) {
      const params = { action, instanceId: second, name: "Other" };
      expect((yield* call(params, "can-ask")).result).toHaveProperty("code");
    }
    expect(yield* accountsLeft).toEqual([kiro, second]);
  }).pipe(Effect.provide(layer));
});
