import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { serviceEnvEntries } from "./service.ts";

import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { SERVICE_ENV_FILE } from "../cloud/serviceProtocol.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { MANAGED_SERVICE_ENV_NAMES } from "../serviceLauncher.ts";
import { readServerSettingsFromDisk } from "../serverSettings.ts";

export interface MachineFinding {
  readonly problem: string;
  readonly fix: string;
}

/** Never names a value: service.env can hold secrets. */
export const serviceEnvFindings = (contents: string, path: string): Array<MachineFinding> => {
  const counts = new Map<string, number>();
  for (const { key } of serviceEnvEntries(contents)) {
    if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const findings: Array<MachineFinding> = [];
  for (const [key, count] of counts) {
    if (count > 1) {
      findings.push({
        problem: `${path} sets ${key} ${count} times; the service uses the last one.`,
        fix: `Keep one ${key} line.`,
      });
    }
    if (MANAGED_SERVICE_ENV_NAMES.has(key.toUpperCase())) {
      findings.push({
        problem: `${path} sets ${key}, which the service ignores.`,
        fix: `Remove the ${key} line.`,
      });
    }
  }
  if (counts.has("T3CODE_HOST") && counts.has("T3CODE_LAN")) {
    findings.push({
      problem: `${path} sets both T3CODE_HOST and T3CODE_LAN; T3CODE_HOST wins.`,
      fix: "Remove T3CODE_HOST to use the network choice from t3 up.",
    });
  }
  return findings;
};

const configString = (config: unknown, key: string): string | undefined => {
  if (config === null || typeof config !== "object") return undefined;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};

/** Enabled instances whose configured executable does not resolve, by instance id. */
export const providerExecutableFindings = Effect.fn("forkDoctor.providerExecutableFindings")(
  function* (settings: Pick<ServerSettings, "providerInstances">) {
    const environment = yield* HostProcess.Environment;
    const home = yield* HostProcess.HomeDirectory;
    const findings: Array<MachineFinding> = [];
    const missing = new Set<string>();
    const names = new Map<string, Array<string>>();
    for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
      if (!resolveProviderInstanceEnabled(instance)) continue;
      if (instance.displayName !== undefined) {
        names.set(instance.displayName, [...(names.get(instance.displayName) ?? []), instanceId]);
      }
      const env = yield* withVendorCliInstallPath(
        yield* mergeProviderInstanceEnvironment(instance.environment, environment),
        environment,
      );
      for (const key of ["binaryPath", "commandPath"]) {
        const command = configString(instance.config, key);
        if (command === undefined) continue;
        if ((yield* resolveCommandPath(expandHomePath(command, home), { env })) !== null) continue;
        missing.add(instanceId);
        findings.push({
          problem: `Provider "${instanceId}": executable ${command} is missing, not executable, or not on PATH.`,
          fix: "Install it, or fix the path in Settings > Providers.",
        });
      }
    }
    for (const [name, ids] of names) {
      if (ids.length < 2) continue;
      findings.push({
        problem: `Providers ${ids.map((id) => `"${id}"`).join(", ")} share the name "${name}".`,
        fix: "Rename all but one in Settings > Providers, so pickers can tell them apart.",
      });
    }
    return { findings, missing };
  },
);

interface ScheduledTaskDependencyRow {
  readonly taskId: string;
  readonly title: string;
  readonly projectId: string;
  readonly threadId: string | null;
  readonly modelSelectionJson: string;
  readonly projectFound: number;
  readonly projectDeletedAt: string | null;
  readonly workspaceRoot: string | null;
  readonly threadFound: number;
  readonly threadDeletedAt: string | null;
}

const REQUIRED_TABLES = [
  "scheduled_tasks",
  "projection_projects",
  "orchestration_v2_projection_threads",
];

const readEnabledTasks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ${sql.in(REQUIRED_TABLES)}
  `;
  if (tables.length < REQUIRED_TABLES.length) return [];
  return yield* sql<ScheduledTaskDependencyRow>`
    SELECT
      task.task_id AS "taskId",
      task.title AS "title",
      task.project_id AS "projectId",
      task.thread_id AS "threadId",
      task.model_selection_json AS "modelSelectionJson",
      project.project_id IS NOT NULL AS "projectFound",
      project.deleted_at AS "projectDeletedAt",
      project.workspace_root AS "workspaceRoot",
      thread.thread_id IS NOT NULL AS "threadFound",
      thread.deleted_at AS "threadDeletedAt"
    FROM scheduled_tasks task
    LEFT JOIN projection_projects project ON project.project_id = task.project_id
    LEFT JOIN orchestration_v2_projection_threads thread ON thread.thread_id = task.thread_id
    WHERE task.enabled = 1
    ORDER BY task.title, task.task_id
  `;
});

const selectedInstanceId = (modelSelectionJson: string): string | undefined => {
  let selection: unknown;
  try {
    selection = JSON.parse(modelSelectionJson);
  } catch {
    return undefined;
  }
  if (selection === null || typeof selection !== "object") return undefined;
  const { _tag, instanceId, provider } = selection as Record<string, unknown>;
  // A project default resolves at run time, so it has no instance to check here.
  if (_tag === "projectDefault") return undefined;
  if (typeof instanceId === "string") return instanceId;
  return typeof provider === "string" ? provider : undefined;
};

/** Enabled scheduled tasks whose project, folder, thread or provider instance is gone or off. */
export const scheduledTaskFindings = Effect.fn("forkDoctor.scheduledTaskFindings")(function* (
  dbPath: string,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  missingExecutables: ReadonlySet<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(dbPath).pipe(Effect.option);
  if (Option.isNone(exists))
    return [
      {
        problem: "Could not check the scheduled task database.",
        fix: "Check the database path and access to its parent folder.",
      },
    ];
  if (!exists.value) return [];
  const rows = yield* readEnabledTasks.pipe(
    Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })),
    Effect.result,
  );
  const fix = "Edit, pause or delete the task in Settings > Scheduled tasks.";
  if (rows._tag === "Failure") {
    return [
      {
        problem: "Could not read the scheduled tasks from the database.",
        fix: "Check database access, locks and the installed T3 version.",
      },
    ];
  }
  const findings: Array<MachineFinding> = [];
  for (const row of rows.success) {
    const task = `Scheduled task "${row.title}" (${row.taskId})`;
    if (!row.projectFound || row.projectDeletedAt !== null) {
      findings.push({ problem: `${task}: its project was deleted.`, fix });
      continue;
    }
    if (row.workspaceRoot !== null) {
      const present = yield* fs.exists(row.workspaceRoot).pipe(Effect.option);
      if (Option.isNone(present)) {
        findings.push({
          problem: `${task}: could not check its project folder.`,
          fix: "Check folder access for the service user.",
        });
      } else if (!present.value) {
        findings.push({
          problem: `${task}: its project folder ${row.workspaceRoot} is missing.`,
          fix: "Restore the folder, or move the task to another project.",
        });
      }
    }
    if (row.threadId !== null && (!row.threadFound || row.threadDeletedAt !== null)) {
      findings.push({ problem: `${task}: its thread was deleted.`, fix });
    }
    const instanceId = selectedInstanceId(row.modelSelectionJson);
    if (instanceId === undefined) continue;
    if (
      !resolveProjectProviderInstanceEnabled(
        settings,
        ProjectId.make(row.projectId),
        ProviderInstanceId.make(instanceId),
      )
    ) {
      findings.push({
        problem: `${task}: provider "${instanceId}" is off or not set up.`,
        fix: "Turn it on in Settings > Providers, or pick another model for the task.",
      });
    } else if (missingExecutables.has(instanceId)) {
      findings.push({
        problem: `${task}: provider "${instanceId}" has no executable (see above).`,
        fix: "Fix the provider, or pick another model for the task.",
      });
    }
  }
  return findings;
});

/** Files of the T3 home that another OS user owns, or that this user cannot write. */
export const ownershipFindings = Effect.fn("forkDoctor.ownershipFindings")(function* (
  paths: ReadonlyArray<string>,
) {
  const userId = yield* HostProcess.UserId;
  if (userId === undefined || (yield* HostProcess.Platform) === "win32") return [];
  const fs = yield* FileSystem.FileSystem;
  const findings: Array<MachineFinding> = [];
  if (userId === 0) {
    findings.push({
      problem: "T3 is running as root.",
      fix: "Run T3 Code and every t3 command as your normal user.",
    });
  }
  const foreign: Array<string> = [];
  const readOnly: Array<string> = [];
  for (const target of paths) {
    const info = yield* fs.stat(target).pipe(Effect.option);
    if (Option.isNone(info)) continue;
    const owner = Option.getOrUndefined(info.value.uid);
    if (owner !== undefined && owner !== userId) foreign.push(`${target} (uid ${owner})`);
    else if ((info.value.mode & 0o200) === 0) readOnly.push(target);
  }
  if (foreign.length > 0) {
    findings.push({
      problem: `Another user owns these paths (your uid is ${userId}):\n    ${foreign.join("\n    ")}`,
      fix: "Check the service account and correct ownership only for paths that belong to it.",
    });
  }
  if (readOnly.length > 0) {
    findings.push({
      problem: `The owner write bit is off for these paths:\n    ${readOnly.join("\n    ")}`,
      fix: "Allow owner writes on the listed paths if the service owns them.",
    });
  }
  return findings;
});

const serviceEnvModeFinding = (path: string, mode: number): Array<MachineFinding> =>
  (mode & 0o044) === 0
    ? []
    : [
        {
          problem: `${path} can be read by other users.`,
          fix: "Restrict the file to its owner if it holds secrets.",
        },
      ];

/** Read-only: prints what it finds and changes nothing. */
export const reportMachineChecks = Effect.fn("forkDoctor.reportMachineChecks")(function* (
  config: ServerConfig.ServerConfig["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* readServerSettingsFromDisk.pipe(
    Effect.provide(ManagedPolicy.layer.pipe(Layer.provideMerge(ServerConfig.layer(config)))),
  );
  const serviceEnvPath = path.join(config.baseDir, SERVICE_ENV_FILE);
  const serviceEnv = yield* fs.readFileString(serviceEnvPath).pipe(Effect.option);
  const serviceEnvInfo = yield* fs.stat(serviceEnvPath).pipe(Effect.option);
  const isWindows = yield* HostProcess.isWindows;
  const providers = yield* providerExecutableFindings(settings);
  const findings = [
    ...(Option.isSome(serviceEnv) ? serviceEnvFindings(serviceEnv.value, serviceEnvPath) : []),
    ...(Option.isSome(serviceEnvInfo) && !isWindows
      ? serviceEnvModeFinding(serviceEnvPath, serviceEnvInfo.value.mode)
      : []),
    ...providers.findings,
    ...(yield* scheduledTaskFindings(config.dbPath, settings, providers.missing)),
    ...(yield* ownershipFindings([
      config.baseDir,
      config.stateDir,
      config.dbPath,
      `${config.dbPath}-wal`,
      `${config.dbPath}-shm`,
      config.settingsPath,
      config.secretsDir,
      serviceEnvPath,
    ])),
  ];
  if (findings.length === 0) {
    yield* Console.log("Machine checks: no problems found.");
    return;
  }
  yield* Console.log(`Machine checks: ${findings.length} to fix.`);
  for (const finding of findings) {
    yield* Console.log(`  ${finding.problem}\n    Fix: ${finding.fix}`);
  }
});
