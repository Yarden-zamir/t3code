import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES,
  ProviderInstanceCustomIcon,
} from "@t3tools/contracts/projectIcon";
import {
  defaultInstanceIdForDriver,
  ProviderAccentColor,
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { type ServerSettings, ServerSettingsError } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Environment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import type { toolkitRegistration } from "../mcp/McpHttpServer.ts";
import { readCaller } from "../mcp/threadAccess.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import { accountsHandler, AccountsTool } from "./accounts/accountsTool.ts";

const IMAGE_FILE_TYPES = {
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
} as const;

const ProviderInstanceUpdateTool = Tool.make("t3_provider_instance_update", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  description: `Change how a provider instance looks. Omitted fields stay. Null clears displayName or accentColor (#rrggbb). Icon: at most one of icon (null: driver logo), svg (SVG text) or imageFile (a .svg, .png or .webp path on the target server, at most ${PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES / 1024} KB).`,
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    instanceId: ProviderInstanceId,
    displayName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    accentColor: Schema.optional(Schema.NullOr(ProviderAccentColor)),
    icon: Schema.optional(Schema.NullOr(ProviderInstanceCustomIcon)),
    svg: Schema.optional(TrimmedNonEmptyString),
    imageFile: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    instanceId: ProviderInstanceId,
    displayName: Schema.NullOr(Schema.String),
    accentColor: Schema.NullOr(Schema.String),
    icon: Schema.NullOr(Schema.String),
  }),
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Environment.ServerEnvironment,
    ThreadCommandExecutor.ThreadCommandExecutor,
    Settings.ServerSettingsService,
    ProviderRegistry.ProviderRegistry,
    FileSystem.FileSystem,
  ],
}).annotate(Tool.Destructive, true);

type Input = typeof ProviderInstanceUpdateTool.parametersSchema.Type;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const decodeIcon = Schema.decodeUnknownEffect(ProviderInstanceCustomIcon);
// Type side only: the stored entry is already decoded, so its secret transforms must not run again.
const decodeConfig = Schema.decodeUnknownEffect(Schema.toType(ProviderInstanceConfig));

/** Undefined keeps a field, null removes it, and any other value replaces it. */
const withFields = (instance: ProviderInstanceConfig, fields: Record<string, unknown>) => {
  const next: Record<string, unknown> = { ...instance };
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  return next;
};

const imageIcon = (mimeType: string, bytes: Uint8Array) =>
  decodeIcon({ kind: "image", mimeType, data: Buffer.from(bytes).toString("base64") }).pipe(
    Effect.mapError((issue) => invalid(issue.message)),
  );

/** The icon the input names, with svg and imageFile read into an image icon; undefined keeps it. */
const resolveIcon = Effect.fn("ProviderInstanceUpdateTool.resolveIcon")(function* (input: Input) {
  const given = [input.icon !== undefined, input.svg !== undefined, input.imageFile !== undefined];
  if (given.filter(Boolean).length > 1)
    return yield* invalid("Give at most one of icon, svg or imageFile.");
  if (input.icon !== undefined) return input.icon;
  if (input.svg !== undefined)
    return yield* imageIcon("image/svg+xml", new TextEncoder().encode(input.svg));
  if (input.imageFile === undefined) return undefined;
  const path = input.imageFile;
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const mimeType = Object.hasOwn(IMAGE_FILE_TYPES, extension)
    ? IMAGE_FILE_TYPES[extension as keyof typeof IMAGE_FILE_TYPES]
    : undefined;
  if (mimeType === undefined) return yield* invalid("imageFile must end in .svg, .png or .webp.");
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs
    .readFile(path)
    .pipe(Effect.mapError(() => invalid(`The file ${path} could not be read on this server.`)));
  return yield* imageIcon(mimeType, bytes);
});

const updateHandler = McpToolAccess.writesEnvironment((input: Input, check) =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const update = Effect.gen(function* () {
      yield* check;
      const context = yield* readCaller();
      const descriptor = yield* (yield* Environment.ServerEnvironment).getDescriptor;
      if (descriptor.environmentId !== context.scope.environmentId)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This credential belongs to another environment.",
        });
      const icon = yield* resolveIcon(input);
      const settings = yield* Settings.ServerSettingsService;
      const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
      let instance: ProviderInstanceConfig | undefined;
      let refused: OrchestratorMcpFailure | undefined;
      // One step on the stored settings: an account removed since the call must not come back.
      const change = Effect.fnUntraced(function* (stored: ServerSettings) {
        const { providerInstances } = stored;
        // A built-in instance has no settings entry until something changes it.
        const entry = Object.hasOwn(providerInstances, input.instanceId)
          ? providerInstances[input.instanceId]
          : providers
              .filter(
                ({ instanceId, driver }) =>
                  instanceId === input.instanceId &&
                  defaultInstanceIdForDriver(driver) === instanceId,
              )
              .map(({ driver }): ProviderInstanceConfig => ({ driver }))[0];
        if (entry === undefined)
          return yield* invalid(`No provider instance has the id ${input.instanceId}.`);
        instance = yield* decodeConfig(
          withFields(entry, {
            displayName: input.displayName,
            accentColor: input.accentColor,
            customIcon: icon,
          }),
        ).pipe(Effect.mapError((issue) => invalid(issue.message)));
        return {
          ...stored,
          providerInstances: { ...providerInstances, [input.instanceId]: instance },
        };
      });
      // Name, color and icon are presentation, so the registry keeps the instance running.
      yield* settings
        .updateWith((stored) =>
          change(stored).pipe(
            Effect.mapError((error) => {
              refused = error;
              return new ServerSettingsError({
                settingsPath: "",
                operation: "normalize",
                cause: error,
              });
            }),
          ),
        )
        .pipe(Effect.mapError(() => refused ?? invalid("The settings could not be saved.")));
      return {
        instanceId: input.instanceId,
        displayName: instance?.displayName ?? null,
        accentColor: instance?.accentColor ?? null,
        icon: instance?.customIcon?.kind ?? null,
      };
    });
    return yield* scope.thread === undefined
      ? update
      : executor.withLock(scope.thread.threadId, update);
  }),
);

/** The tools for provider instances: how one looks, and the accounts with their groups. */
export const ProviderInstanceUpdateToolkit = Toolkit.make(ProviderInstanceUpdateTool, AccountsTool);
export const providerInstanceUpdateHandlers = McpToolAccess.toLayer(ProviderInstanceUpdateToolkit, {
  t3_provider_instance_update: updateHandler,
  t3_accounts: accountsHandler,
});

export const registerProviderInstanceUpdate = (register: typeof toolkitRegistration) =>
  register(ProviderInstanceUpdateToolkit, providerInstanceUpdateHandlers).pipe(
    Layer.provide(ThreadCommandExecutor.layer),
  );
