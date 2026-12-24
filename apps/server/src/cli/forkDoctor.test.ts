import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";

import * as ProcessRunner from "../processRunner.ts";
import { doctorCommand } from "./doctor.ts";
import {
  ownershipFindings,
  providerExecutableFindings,
  scheduledTaskFindings,
  serviceEnvFindings,
} from "./forkDoctor.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);

it("service.env: names repeated, ignored and conflicting keys, never their values", () => {
  const findings = serviceEnvFindings(
    [
      "# comment",
      "T3CODE_PORT=3773",
      "export T3CODE_PORT=4000",
      "PATH=/secret/bin",
      "T3CODE_HOST=0.0.0.0",
      "T3CODE_LAN=true",
      'API_TOKEN="hunter2',
      "PRIVATE_KEY_LINE=left",
      'PRIVATE_KEY_LINE=right"',
    ].join("\n"),
    "/home/u/.t3/service.env",
  );
  assert.deepEqual(
    findings.map((finding) => finding.problem),
    [
      "/home/u/.t3/service.env sets T3CODE_PORT 2 times; the service uses the last one.",
      "/home/u/.t3/service.env sets PATH, which the service ignores.",
      "/home/u/.t3/service.env sets both T3CODE_HOST and T3CODE_LAN; T3CODE_HOST wins.",
    ],
  );
  assert.include(findings.at(-1)?.fix ?? "", "Remove T3CODE_HOST");
  const text = JSON.stringify(findings);
  for (const value of ["4000", "/secret/bin", "0.0.0.0", "hunter2"]) {
    assert.notInclude(text, value);
  }
  assert.deepEqual(serviceEnvFindings("T3CODE_PORT=3773\n", "service.env"), []);
});

it.layer(NodeServices.layer)("fork doctor", (it) => {
  it.effect("providers: flags missing executables of enabled instances and shared names", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-doctor-bin-" });
      const present = path.join(dir, "codex");
      yield* fs.writeFileString(present, "#!/bin/sh\n");
      yield* fs.chmod(present, 0o755);
      const missing = path.join(dir, "claude");
      const settings = decodeSettings({
        providerInstances: {
          claudeWork: {
            driver: "claudeAgent",
            displayName: "Claude",
            config: { binaryPath: missing },
          },
          claudeHome: { driver: "claudeAgent", displayName: "Claude" },
          codex: { driver: "codex", config: { binaryPath: "~/codex" } },
          onPath: { driver: "codex", config: { binaryPath: "codex" } },
          replay: { driver: "acpRegistry", enabled: true, config: { commandPath: missing } },
          off: { driver: "codex", enabled: false, config: { binaryPath: missing } },
        },
      });
      const result = yield* providerExecutableFindings(settings).pipe(
        Effect.provideService(HostProcess.Environment, { PATH: dir }),
        Effect.provideService(HostProcess.HomeDirectory, dir),
      );
      assert.deepEqual(
        result.findings.map((finding) => finding.problem),
        [
          `Provider "claudeWork": executable ${missing} is missing, not executable, or not on PATH.`,
          `Provider "replay": executable ${missing} is missing, not executable, or not on PATH.`,
          `Providers "claudeWork", "claudeHome" share the name "Claude".`,
        ],
      );
      assert.deepEqual([...result.missing], ["claudeWork", "replay"]);
    }),
  );

  it.effect("scheduled tasks: names the missing project, folder, thread and provider", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-doctor-tasks-" });
      const dbPath = path.join(dir, "statev2.sqlite");
      const gone = path.join(dir, "gone");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE scheduled_tasks (task_id TEXT, title TEXT, enabled INTEGER, project_id TEXT, thread_id TEXT, model_selection_json TEXT)`;
        yield* sql`CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT, deleted_at TEXT)`;
        yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, deleted_at TEXT)`;
        yield* sql`INSERT INTO projection_projects VALUES ('live', ${dir}, NULL), ('moved', ${gone}, NULL), ('trashed', ${dir}, '2026-01-01')`;
        yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('t-live', NULL), ('t-trashed', '2026-01-01')`;
        const codex = JSON.stringify({ instanceId: "codex", model: "gpt" });
        yield* sql`INSERT INTO scheduled_tasks VALUES
          ('1', 'Fine', 1, 'live', 't-live', ${codex}),
          ('2', 'Default model', 1, 'live', NULL, '{"_tag":"projectDefault"}'),
          ('3', 'Paused', 0, 'trashed', NULL, ${codex}),
          ('4', 'No project', 1, 'trashed', NULL, ${codex}),
          ('5', 'Lost project', 1, 'unknown', NULL, ${codex}),
          ('6', 'Moved', 1, 'moved', NULL, ${codex}),
          ('7', 'Old thread', 1, 'live', 't-trashed', ${codex}),
          ('8', 'Off provider', 1, 'live', NULL, '{"instanceId":"cursor","model":"m"}'),
          ('9', 'Broken provider', 1, 'live', NULL, '{"provider":"claudeWork","model":"m"}')`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      const settings = decodeSettings({
        providerInstances: { claudeWork: { driver: "claudeAgent" } },
      });

      const inaccessible = yield* scheduledTaskFindings(
        path.join(dbPath, "child"),
        settings,
        new Set(),
      );
      assert.include(inaccessible[0]?.problem ?? "", "Could not check");
      const findings = yield* scheduledTaskFindings(dbPath, settings, new Set(["claudeWork"]));

      assert.deepEqual(
        findings.map((finding) => finding.problem),
        [
          `Scheduled task "Broken provider" (9): provider "claudeWork" has no executable (see above).`,
          `Scheduled task "Lost project" (5): its project was deleted.`,
          `Scheduled task "Moved" (6): its project folder ${gone} is missing.`,
          `Scheduled task "No project" (4): its project was deleted.`,
          `Scheduled task "Off provider" (8): provider "cursor" is off or not set up.`,
          `Scheduled task "Old thread" (7): its thread was deleted.`,
        ],
      );
      assert.deepEqual(
        yield* scheduledTaskFindings(path.join(dir, "absent.sqlite"), settings, new Set()),
        [],
      );
    }),
  );

  it.effect("ownership: names root, files of another user and read-only files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-doctor-owner-" });
      const settingsPath = path.join(baseDir, "settings.json");
      const absent = path.join(baseDir, "absent");
      yield* fs.writeFileString(settingsPath, "{}");
      yield* fs.chmod(settingsPath, 0o444);
      const realUid = Option.getOrThrow((yield* fs.stat(baseDir)).uid);
      const paths = [baseDir, settingsPath, absent];

      const own = yield* ownershipFindings(paths).pipe(
        Effect.provideService(HostProcess.UserId, realUid),
        Effect.provideService(HostProcess.Platform, "linux"),
      );
      assert.deepEqual(own, [
        {
          problem: `The owner write bit is off for these paths:\n    ${settingsPath}`,
          fix: "Allow owner writes on the listed paths if the service owns them.",
        },
      ]);

      const asRoot = yield* ownershipFindings(paths).pipe(
        Effect.provideService(HostProcess.UserId, 0),
        Effect.provideService(HostProcess.Platform, "linux"),
      );
      assert.deepEqual(
        asRoot.map((finding) => finding.problem),
        [
          "T3 is running as root.",
          `Another user owns these paths (your uid is 0):\n    ${baseDir} (uid ${realUid})\n    ${settingsPath} (uid ${realUid})`,
        ],
      );
      assert.equal(
        asRoot[1]?.fix,
        "Check the service account and correct ownership only for paths that belong to it.",
      );

      assert.deepEqual(
        yield* ownershipFindings(paths).pipe(
          Effect.provideService(HostProcess.UserId, 0),
          Effect.provideService(HostProcess.Platform, "win32"),
        ),
        [],
      );
    }),
  );
});

// An empty home, so no boot service unit installed on this machine is read.
const layerHost = Layer.mergeAll(
  ProcessRunner.layer,
  Layer.effect(
    HostProcess.HomeDirectory,
    FileSystem.FileSystem.pipe(Effect.flatMap((fs) => fs.makeTempDirectoryScoped())),
  ),
  Layer.succeed(HostProcess.Environment, {}),
  NetService.layer,
  TestConsole.layer,
).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

it.effect("t3 doctor prints the machine checks before the database report", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-doctor-cli-" });
    const stateDir = path.join(baseDir, "userdata");
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.writeFileString(path.join(baseDir, "service.env"), "T3CODE_PORT=1\nT3CODE_PORT=2\n");
    yield* fs.chmod(path.join(baseDir, "service.env"), 0o600);
    yield* SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql`CREATE TABLE fixture (id INTEGER)`),
      Effect.provide(NodeSqliteClient.layer({ filename: path.join(stateDir, "statev2.sqlite") })),
    );

    yield* Command.runWith(doctorCommand, { version: "0.0.0" })([
      "--base-dir",
      baseDir,
      "--dry-run",
    ]).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: { T3CODE_PORT: "3773", T3CODE_TRACE_FILE: path.join(baseDir, "trace.ndjson") },
          }),
        ),
      ),
    );

    const lines = yield* TestConsole.logLines;
    assert.equal(lines[0], "Machine checks: 1 to fix.");
    assert.include(String(lines[1]), "service.env sets T3CODE_PORT 2 times");
    assert.include(String(lines[2]), "Database:");
  }).pipe(Effect.provide(layerHost)),
);
