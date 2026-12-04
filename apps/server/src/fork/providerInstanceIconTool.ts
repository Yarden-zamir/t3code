import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES,
  ProviderInstanceCustomIcon,
  ProviderInstanceId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as Environment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import type { toolkitRegistration } from "../mcp/McpHttpServer.ts";
import { readCaller } from "../mcp/threadAccess.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";

const IMAGE_FILE_TYPES = {
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
} as const;

const ProviderInstanceIconSetTool = Tool.make("t3_provider_instance_icon_set", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  description: `Set the icon of a provider instance, which replaces its driver logo. Give exactly one of icon (null restores the logo), svg (SVG text) or imageFile (a .svg, .png or .webp path on the target server). Images are at most ${PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES / 1024} KB.`,
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    instanceId: ProviderInstanceId,
    icon: Schema.optional(Schema.NullOr(ProviderInstanceCustomIcon)),
    svg: Schema.optional(TrimmedNonEmptyString),
    imageFile: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({ instanceId: ProviderInstanceId, icon: Schema.NullOr(Schema.String) }),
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

type Input = typeof ProviderInstanceIconSetTool.parametersSchema.Type;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const decodeIcon = Schema.decodeUnknownEffect(ProviderInstanceCustomIcon);

const imageIcon = (mimeType: string, bytes: Uint8Array) =>
  decodeIcon({ kind: "image", mimeType, data: Buffer.from(bytes).toString("base64") }).pipe(
    Effect.mapError((issue) => invalid(issue.message)),
  );

/** The icon the input names, with svg and imageFile read into an image icon. */
const resolveIcon = Effect.fn("ProviderInstanceIconTool.resolveIcon")(function* (input: Input) {
  const given = [input.icon !== undefined, input.svg !== undefined, input.imageFile !== undefined];
  if (given.filter(Boolean).length !== 1)
    return yield* invalid("Give exactly one of icon, svg or imageFile.");
  if (input.icon !== undefined) return input.icon;
  if (input.svg !== undefined)
    return yield* imageIcon("image/svg+xml", new TextEncoder().encode(input.svg));
  const path = input.imageFile!;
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

const iconSetHandler = McpToolAccess.writesEnvironment((input: Input, check) =>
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
      const current = yield* settings.getSettings.pipe(
        Effect.mapError(() => invalid("The settings could not be read.")),
      );
      // A built-in instance has no settings entry until something changes it.
      const driver = Object.hasOwn(current.providerInstances, input.instanceId)
        ? current.providerInstances[input.instanceId]!.driver
        : (yield* (yield* ProviderRegistry.ProviderRegistry).getProviders).find(
            (provider) => provider.instanceId === input.instanceId,
          )?.driver;
      if (driver === undefined)
        return yield* invalid(`No provider instance has the id ${input.instanceId}.`);
      const { customIcon: _replaced, ...instance } = current.providerInstances[
        input.instanceId
      ] ?? { driver };
      yield* settings
        .updateProviderInstance({
          operation: "upsert",
          instanceId: input.instanceId,
          instance: icon === null ? instance : { ...instance, customIcon: icon },
        })
        .pipe(Effect.mapError(() => invalid("The settings could not be saved.")));
      return { instanceId: input.instanceId, icon: icon?.kind ?? null };
    });
    return yield* scope.thread === undefined
      ? update
      : executor.withLock(scope.thread.threadId, update);
  }),
);

export const ProviderInstanceIconToolkit = Toolkit.make(ProviderInstanceIconSetTool);
export const providerInstanceIconHandlers = McpToolAccess.toLayer(ProviderInstanceIconToolkit, {
  t3_provider_instance_icon_set: iconSetHandler,
});

export const registerProviderInstanceIcon = (register: typeof toolkitRegistration) =>
  register(ProviderInstanceIconToolkit, providerInstanceIconHandlers).pipe(
    Layer.provide(ThreadCommandExecutor.layer),
  );
