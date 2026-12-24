/**
 * Fork: the commands that this machine runs itself (MM-501), for its kitshn card. A server that
 * runs as the background service runs `installUpdate` itself (MM-505, `ForkUpdates`).
 */
import {
  AuthSessionId,
  CommandId,
  ProjectId,
  ScheduledTaskId,
} from "@t3tools/contracts/baseSchemas";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import type { MachineCommandInput, MachineCommandKind } from "@t3tools/contracts/machineMap";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServiceLauncherClient from "../../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../../config.ts";
import * as ProcessDiagnostics from "../../diagnostics/ProcessDiagnostics.ts";
import * as TraceDiagnostics from "../../diagnostics/TraceDiagnostics.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as HostResources from "../../resourceTelemetry/HostResources.ts";
import * as ResourceTelemetry from "../../resourceTelemetry/ResourceTelemetry.ts";
import * as ScheduledTasks from "../../scheduledTasks/ScheduledTaskService.ts";
import { getAutoBootstrapThreadModelSelection } from "../../serverRuntimeStartup.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ForkUpdates from "../ForkUpdates.ts";
import { programName, redactSecretsInText } from "../redactUrlSecrets.ts";

/** What a command reports to its kitshn op. */
export interface CommandOutcome {
  readonly ok: boolean;
  readonly result: unknown;
  readonly error: string | null;
  /** `restartServer`: exit once the result is sent, so the supervisor starts the server again. */
  readonly restartAfterReply?: true;
}

/** These run in the desktop app. The server only holds them for it (MM-1402). */
const DESKTOP_COMMAND_KINDS: ReadonlySet<MachineCommandKind> = new Set([
  "installUpdate",
  "reloadWindows",
]);

const SERVER_COMMAND_KINDS: ReadonlyArray<MachineCommandKind> = [
  "stopAllAgents",
  "pauseScheduledTasks",
  "resumeScheduledTasks",
  "setScheduledTaskEnabled",
  "runScheduledTask",
  "startThread",
  "revokeClient",
  "collectDiagnostics",
];

const PausedTaskIds = Schema.fromJsonString(Schema.Array(Schema.String));
const decodePausedTaskIds = Schema.decodeUnknownEffect(PausedTaskIds);
const encodePausedTaskIds = Schema.encodeEffect(PausedTaskIds);

/**
 * MM-1002: `dev <7-character commit>` for a server that runs from a git checkout, for example
 * `vp run dev`, or `release` for a packaged release.
 */
export function buildLabel(commit: string | null): string {
  return commit === null ? "release" : `dev ${commit.slice(0, 7)}`;
}

const percent = (fraction: number) => Math.round(fraction * 1000) / 10;

const errorText = (cause: unknown): string =>
  (typeof cause === "object" && cause !== null && "message" in cause
    ? String((cause as { readonly message: unknown }).message)
    : String(cause)
  ).slice(0, 500);

export class MachineHost extends Context.Service<
  MachineHost,
  {
    /** MM-1402: the desktop app runs this command, not the server. */
    readonly isDesktopCommand: (kind: MachineCommandKind) => boolean;
    /** MM-502: the commands this machine can run now. */
    readonly supportedCommands: (input: {
      readonly desktopConnected: boolean;
    }) => ReadonlyArray<MachineCommandKind>;
    /**
     * MM-501: runs one server command for a kitshn op. `commandId` makes the ids of the
     * orchestration commands that it starts. Never fails; the outcome carries the error.
     */
    readonly runInput: (
      commandId: string,
      input: MachineCommandInput,
    ) => Effect.Effect<CommandOutcome>;
    /** Ends this process so that its supervisor starts the server again. */
    readonly restartProcess: Effect.Effect<void>;
    /** A supervisor starts the server again after `restartProcess`. */
    readonly supervised: boolean;
  }
>()("t3/fork/machineMap/MachineHost") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const threadLaunch = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const hostResources = yield* HostResources.HostResources;
  const processDiagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
  const traceDiagnostics = yield* TraceDiagnostics.TraceDiagnostics;
  const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
  const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  // Scheduled tasks that `pauseScheduledTasks` turned off; `resumeScheduledTasks` turns on only those.
  const pausedTasksPath = path.join(config.stateDir, "paused-scheduled-tasks.json");
  const readPausedTaskIds = fileSystem.readFileString(pausedTasksPath).pipe(
    Effect.flatMap(decodePausedTaskIds),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
  const writePausedTaskIds = (ids: ReadonlyArray<string>) =>
    encodePausedTaskIds(ids).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({ filePath: pausedTasksPath, contents }),
      ),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.catch((cause) =>
        Effect.logWarning("Could not save the paused scheduled tasks.", { cause: String(cause) }),
      ),
    );
  const forkUpdates = yield* ForkUpdates.ForkUpdates;

  const descriptor = yield* environment.getDescriptor;
  // systemd sets INVOCATION_ID for every unit it runs, so a plain systemd service restarts too.
  const underSystemd = Option.isSome(
    yield* Config.String("INVOCATION_ID").pipe(Config.option, Effect.orElseSucceed(Option.none)),
  );
  // Desktop: the backend manager restarts an exit it did not ask for. `t3 service`: the launcher
  // exits, and systemd or launchd starts it again. A foreground `t3` has nobody to restart it.
  const supervised = config.mode === "desktop" || launcher.managed || underSystemd;

  // A server that runs from a git checkout (`vp run dev`) reports its commit.
  // It runs once, at the first diagnostics, so most servers never spawn git.
  const defaultBuild = yield* path.fromFileUrl(new URL(import.meta.url)).pipe(
    Effect.flatMap((modulePath) =>
      processRunner
        .run({
          command: "git",
          args: ["rev-parse", "--short=7", "HEAD"],
          cwd: path.dirname(modulePath),
          timeout: Duration.seconds(5),
        })
        .pipe(
          Effect.map((output) => (output.code === 0 ? output.stdout.trim() : "")),
          Effect.orElseSucceed(() => ""),
          Effect.map((commit) => buildLabel(commit.length > 0 ? commit : null)),
        ),
    ),
    Effect.orElseSucceed((): string => "release"),
    Effect.cached,
  );

  const isDesktopCommand: MachineHost["Service"]["isDesktopCommand"] = (kind) =>
    DESKTOP_COMMAND_KINDS.has(kind) && !(kind === "installUpdate" && forkUpdates.available);

  const supportedCommands: MachineHost["Service"]["supportedCommands"] = (input) => [
    ...(supervised ? (["restartServer"] as const) : []),
    ...SERVER_COMMAND_KINDS,
    ...(forkUpdates.available ? (["installUpdate"] as const) : []),
    ...(input.desktopConnected ? [...DESKTOP_COMMAND_KINDS].filter(isDesktopCommand) : []),
  ];

  const succeed = (result: unknown): CommandOutcome => ({ ok: true, result, error: null });
  const fail = (error: string): CommandOutcome => ({ ok: false, result: null, error });

  const stopAllAgents = Effect.fn("MachineHost.stopAllAgents")(function* (commandId: string) {
    const snapshot = yield* threads.getShellSnapshot();
    const running = snapshot.threads.filter((thread) => thread.activeRunId !== null);
    const results = yield* Effect.forEach(
      running,
      (thread) =>
        threads
          .interruptThread({
            projectId: thread.projectId,
            commandId: CommandId.make(`machine-map:${commandId}:${thread.id}`),
            threadId: thread.id,
            reason: "Stopped from the machine map.",
          })
          .pipe(Effect.result),
      { concurrency: 4 },
    );
    return succeed({
      interrupted: results.filter((result) => result._tag === "Success").length,
      failed: results.filter((result) => result._tag === "Failure").length,
    });
  });

  // One pause or resume at a time, so neither loses the other's write of the paused task ids.
  const pauseLock = yield* Semaphore.make(1);

  const pauseScheduledTasks = Effect.gen(function* () {
    const { tasks } = yield* scheduledTasks.list();
    const enabled = tasks.filter((task) => task.enabled).map((task) => task.id);
    const before = yield* readPausedTaskIds;
    // Saved before any task goes off, so a pause cut short (kitshn's limit, a shutdown) still lets
    // resume find every task it turned off. Resuming a task that stayed on changes nothing.
    yield* writePausedTaskIds([...new Set([...before, ...enabled])]);
    const failed = new Set<string>();
    for (const id of enabled) {
      const result = yield* scheduledTasks.setEnabled({ id, enabled: false }).pipe(Effect.result);
      if (result._tag === "Failure") failed.add(id);
    }
    if (failed.size > 0) {
      yield* writePausedTaskIds([
        ...new Set([...before, ...enabled.filter((id) => !failed.has(id))]),
      ]);
    }
    return succeed({ paused: enabled.length - failed.size, failed: failed.size });
  }).pipe(pauseLock.withPermit);

  const resumeScheduledTasks = Effect.gen(function* () {
    const pausedTaskIds = yield* readPausedTaskIds;
    const { tasks } = yield* scheduledTasks.list();
    const existing = new Set<string>(tasks.map((task) => task.id));
    const toResume = pausedTaskIds.filter((id) => existing.has(id));
    const failed: Array<string> = [];
    for (const id of toResume) {
      const result = yield* scheduledTasks
        .setEnabled({ id: ScheduledTaskId.make(id), enabled: true })
        .pipe(Effect.result);
      if (result._tag === "Failure") failed.push(id);
    }
    yield* writePausedTaskIds(failed);
    return succeed({ resumed: toResume.length - failed.length, failed: failed.length });
  }).pipe(pauseLock.withPermit);

  const startThread = Effect.fn("MachineHost.startThread")(function* (
    commandId: string,
    input: Extract<MachineCommandInput, { readonly _tag: "startThread" }>,
  ) {
    const projectId = ProjectId.make(input.projectId);
    const project = yield* projects.getById(projectId);
    if (Option.isNone(project)) return fail(`No project ${input.projectId} on this machine.`);
    const current = yield* settings.getSettings;
    const resolved = resolveProjectSettings(current, projectId, project.value).settings;
    // Same as `t3_thread_launch` with no choices: the project defaults, in its root.
    const launched = yield* threadLaunch.launch({
      commandId: CommandId.make(`machine-map:${commandId}`),
      projectId,
      title: input.title,
      modelSelection: resolved.defaultModelSelection ?? getAutoBootstrapThreadModelSelection(),
      runtimeMode: resolved.defaultRuntimeMode,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      workspaceStrategy: { type: "root" },
      initialMessage: { text: input.message, attachments: [] },
      createdBy: "system",
      creationSource: "server",
    });
    return succeed({ threadId: launched.threadId });
  });

  const collectDiagnostics = Effect.gen(function* () {
    const [processes, traces, resources] = yield* Effect.all([
      processDiagnostics.read,
      traceDiagnostics.read({
        traceFilePath: config.serverTracePath,
        maxFiles: config.traceMaxFiles,
      }),
      hostResources.read,
    ]);
    // `read` refreshed the snapshot, so `latest` holds the same processes, with their names.
    const names = new Map(
      (yield* telemetry.latest).processes.map((entry) => [entry.identity.pid, entry.name]),
    );
    // The kitshn provider sends this out, so nothing secret goes in.
    return succeed({
      versions: {
        t3: descriptor.serverVersion,
        build: yield* defaultBuild,
        node: process.version,
        platform: descriptor.platform,
      },
      resources: {
        cpuPercent: resources.cpuUtilization === null ? null : percent(resources.cpuUtilization),
        cpuCount: resources.cpuCount,
        availableMemoryBytes: resources.availableMemoryBytes,
        totalMemoryBytes: resources.totalMemoryBytes,
      },
      recentErrors: [
        ...traces.latestFailures.slice(0, 10).map((failure) => ({
          kind: "failure",
          name: failure.name,
          message: redactSecretsInText(failure.cause).slice(0, 300),
          at: DateTime.formatIso(failure.endedAt),
        })),
        ...traces.latestWarningAndErrorLogs.slice(0, 10).map((log) => ({
          kind: log.level,
          name: log.spanName,
          message: redactSecretsInText(log.message).slice(0, 300),
          at: DateTime.formatIso(log.seenAt),
        })),
      ],
      processes: processes.processes.slice(0, 40).map((entry) => ({
        pid: entry.pid,
        cpuPercent: entry.cpuPercent,
        rssBytes: entry.rssBytes,
        elapsed: entry.elapsed,
        command: programName(names.get(entry.pid), entry.command).slice(0, 160),
      })),
    });
  });

  const runInput: MachineHost["Service"]["runInput"] = Effect.fnUntraced(
    function* (commandId, input) {
      switch (input._tag) {
        case "restartServer":
          return supervised
            ? { ...succeed({ restarting: true }), restartAfterReply: true as const }
            : fail("No supervisor restarts this server, so it does not stop itself.");
        case "stopAllAgents":
          return yield* stopAllAgents(commandId);
        case "pauseScheduledTasks":
          return yield* pauseScheduledTasks;
        case "resumeScheduledTasks":
          return yield* resumeScheduledTasks;
        case "setScheduledTaskEnabled":
          yield* scheduledTasks.setEnabled({
            id: ScheduledTaskId.make(input.taskId),
            enabled: input.enabled,
          });
          return succeed({ taskId: input.taskId, enabled: input.enabled });
        case "runScheduledTask":
          return succeed(yield* scheduledTasks.runNow({ id: ScheduledTaskId.make(input.taskId) }));
        case "startThread":
          return yield* startThread(commandId, input);
        case "revokeClient":
          return succeed({
            revoked: yield* auth.revokeSession(AuthSessionId.make(input.sessionId)),
          });
        case "collectDiagnostics":
          return yield* collectDiagnostics;
        case "installUpdate":
          return forkUpdates.available
            ? succeed(yield* forkUpdates.install({ whenIdle: input.whenIdle }))
            : fail("This command runs in the desktop app.");
        case "reloadWindows":
          return fail("This command runs in the desktop app.");
      }
    },
    (effect, _commandId, input) =>
      effect.pipe(
        Effect.catch((cause) => Effect.succeed(fail(errorText(cause)))),
        Effect.withSpan("MachineHost.run", { attributes: { kind: input._tag } }),
      ),
  );

  const restartProcess = Effect.sync(() => {
    // SIGTERM runs the normal shutdown: provider sessions stop and finalizers run.
    process.kill(process.pid, "SIGTERM");
  });

  return MachineHost.of({
    isDesktopCommand,
    supportedCommands,
    runInput,
    restartProcess,
    supervised,
  });
});

export const layer = Layer.effect(MachineHost, make);
