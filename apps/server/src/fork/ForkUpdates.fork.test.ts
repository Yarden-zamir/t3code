import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import type { TerminalMetadataStreamEvent, TerminalSummary } from "@t3tools/contracts/terminal";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SqlClient from "effect/sql/SqlClient";
import { describe, expect, it } from "vite-plus/test";

import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ForkUpdates from "./ForkUpdates.ts";
import { nextTerminalHold, TERMINAL_HOLD_MAX, TERMINAL_HOLD_NOTICE_LEAD } from "./ForkUpdates.ts";

const max = Duration.toMillis(TERMINAL_HOLD_MAX);
const lead = Duration.toMillis(TERMINAL_HOLD_NOTICE_LEAD);

describe("nextTerminalHold", () => {
  it("installs at once when no terminal thread program runs", () => {
    expect(nextTerminalHold(null, false, 0)).toEqual({ action: "install", hold: null });
    expect(nextTerminalHold({ since: 0, noticedAt: null }, false, 1).action).toBe("install");
  });

  it("holds for the maximum, then prints the notice, then installs after the lead", () => {
    let step = nextTerminalHold(null, true, 0);
    expect(step.action).toBe("wait");
    step = nextTerminalHold(step.hold, true, max - 1);
    expect(step.action).toBe("wait");
    step = nextTerminalHold(step.hold, true, max);
    expect(step.action).toBe("notify");
    // The notice goes out once.
    step = nextTerminalHold(step.hold, true, max + lead - 1);
    expect(step.action).toBe("wait");
    step = nextTerminalHold(step.hold, true, max + lead);
    expect(step).toEqual({ action: "install", hold: null });
  });
});

const program = (threadId: string, running: boolean): TerminalSummary => ({
  threadId,
  terminalId: "default",
  cwd: "/work",
  worktreePath: null,
  status: "running",
  pid: 1,
  exitCode: null,
  exitSignal: null,
  hasRunningSubprocess: running,
  label: "Terminal",
  updatedAt: "2026-10-24T00:00:00.000Z",
});

const command = { kind: "command" };

/** A desktop server with one terminal thread (`thread:terminal`) and one agent thread. */
const desktopServer = Effect.gen(function* () {
  const listeners: Array<(event: TerminalMetadataStreamEvent) => Effect.Effect<void>> = [];
  const notices = yield* Queue.unbounded<string>();
  const agent = { activeRunId: null as string | null, pendingBackgroundTasks: [] as unknown[] };
  const reads: Array<ReadonlyArray<string>> = [];
  const services = yield* Layer.build(
    ForkUpdates.layer.pipe(
      Layer.provideMerge(ServerSettings.layerTest({ forkUpdateMode: "automatic" })),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-fork-updates-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
          // Not the background service, so no headless update check runs.
          Layer.mock(ServiceLauncherClient.ServiceLauncherClient)({
            managed: false,
            protocol: undefined,
          }),
          Layer.mock(ServerSelfUpdate.ServerSelfUpdate)({}),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getShellSnapshot: (options) =>
              Effect.sync(() => {
                const threadIds: ReadonlyArray<string> = options?.threadIds ?? [];
                reads.push(threadIds);
                const threads = [
                  {
                    id: "thread:terminal",
                    providerInstanceId: TERMINAL_THREAD_INSTANCE_ID,
                    activeRunId: null,
                  },
                  { id: "thread:agent", providerInstanceId: "codex", ...agent },
                ];
                return { threads: threads.filter(({ id }) => threadIds.includes(id)) } as never;
              }),
          }),
          Layer.mock(TerminalManager.TerminalManager)({
            subscribeMetadata: (listener) =>
              Effect.sync(() => {
                listeners.push(listener);
                return () => {};
              }),
            forkPrintNotice: ({ threadId }) => Queue.offer(notices, threadId).pipe(Effect.asVoid),
          }),
          ManagedPolicy.layerTest(),
          ServerLifecycleEvents.layer,
          FetchHttpClient.layer,
          NodeServices.layer,
        ),
      ),
    ),
  );
  const forkUpdates = Context.get(services, ForkUpdates.ForkUpdates);
  const sql = Context.get(services, SqlClient.SqlClient);
  const setRun = (status: string) => sql`
    INSERT OR REPLACE INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, payload_json
    ) VALUES ('run:1', 'thread:agent', 1, 'codex', ${status}, '2026-12-27T00:00:00.000Z', '{}')
  `;
  const setBackgroundTasks = (tasks: string) => sql`
    INSERT OR REPLACE INTO orchestration_v2_projection_provider_threads (
      provider_thread_id, thread_id, provider, provider_instance_id, status, updated_at, payload_json
    ) VALUES ('provider:1', 'thread:agent', 'codex', 'codex', 'idle', '2026-12-27T00:00:00.000Z',
      ${`{"pendingBackgroundTasks":${tasks}}`})
  `;
  const setTerminals = (terminals: ReadonlyArray<TerminalSummary>) =>
    Effect.forEach(listeners, (listener) => listener({ type: "snapshot", terminals }), {
      discard: true,
    });
  return {
    agent,
    notices,
    reads,
    setRun,
    setBackgroundTasks,
    setTerminals,
    settings: Context.get(services, ServerSettings.ServerSettingsService),
    mayInstall: (automatic = true) => forkUpdates.mayInstall({ heldSince: 0, automatic }),
  };
});

describe("ForkUpdates.mayInstall (the desktop app asks before a restart)", () => {
  effectIt.effect("says no while an agent or its background command runs", () =>
    Effect.gen(function* () {
      const server = yield* desktopServer;
      yield* server.setTerminals([program("thread:agent", true)]);
      expect(yield* server.mayInstall()).toBe(true);
      yield* server.setTerminals([]);
      yield* server.setRun("running");
      server.agent.activeRunId = "run:1";
      expect(yield* server.mayInstall()).toBe(false);
      yield* server.setRun("completed");
      server.agent.activeRunId = null;
      yield* server.setBackgroundTasks('[{"kind":"command"}]');
      server.agent.pendingBackgroundTasks = [command];
      expect(yield* server.mayInstall()).toBe(false);
      yield* server.setBackgroundTasks("[]");
      server.reads.length = 0;
      expect(yield* server.mayInstall()).toBe(true);
      // Without a candidate, no thread is read at all.
      expect(server.reads).toEqual([]);
    }),
  );

  effectIt.effect("sees a terminal program that started since the last answer", () =>
    Effect.gen(function* () {
      const server = yield* desktopServer;
      expect(yield* server.mayInstall()).toBe(true);
      yield* server.setTerminals([program("thread:terminal", true)]);
      expect(yield* server.mayInstall()).toBe(false);
      yield* server.setTerminals([program("thread:terminal", false)]);
      expect(yield* server.mayInstall()).toBe(true);
      expect(yield* Queue.size(server.notices)).toBe(0);
    }),
  );

  effectIt.effect("holds at most the maximum, then prints one notice and allows after it", () =>
    Effect.gen(function* () {
      const server = yield* desktopServer;
      yield* server.setTerminals([program("thread:terminal", true)]);
      expect(yield* server.mayInstall()).toBe(false);
      yield* TestClock.adjust(TERMINAL_HOLD_MAX);
      expect(yield* server.mayInstall()).toBe(false);
      expect(yield* server.mayInstall()).toBe(false);
      expect(yield* Queue.size(server.notices)).toBe(1);
      yield* TestClock.adjust(TERMINAL_HOLD_NOTICE_LEAD);
      expect(yield* server.mayInstall()).toBe(true);
    }),
  );

  effectIt.effect("says no to an automatic wait after a switch to manual or a block", () =>
    Effect.gen(function* () {
      const server = yield* desktopServer;
      yield* server.settings.updateSettings({ forkUpdateMode: "manual" });
      expect(yield* server.mayInstall()).toBe(false);
      expect(yield* server.mayInstall(false)).toBe(true);
      yield* server.settings.updateSettings({
        forkUpdateMode: "automatic",
        blockBackgroundNetwork: true,
        backgroundNetworkOverrides: {},
      });
      expect(yield* server.mayInstall()).toBe(false);
    }),
  );
});

describe("ForkUpdates.firstReadyEvent (launcher relink)", () => {
  effectIt.effect(
    "finds a ready event published between the snapshot read and the subscription",
    () =>
      Effect.gen(function* () {
        const real = yield* ServerLifecycleEvents.ServerLifecycleEvents;
        const published = yield* Deferred.make<void>();
        // A subscription after the publish never sees "ready" again, so it ends empty.
        const lifecycle: ServerLifecycleEvents.ServerLifecycleEvents["Service"] = {
          ...real,
          snapshot: real.snapshot.pipe(
            Effect.tap(() =>
              real
                .publish({ version: 1, type: "ready", payload: {} as never })
                .pipe(Effect.andThen(Deferred.succeed(published, undefined))),
            ),
          ),
          stream: Stream.unwrap(
            Deferred.isDone(published).pipe(
              Effect.map((done) => (done ? Stream.empty : real.stream)),
            ),
          ),
        };
        const ready = yield* ForkUpdates.firstReadyEvent(lifecycle);
        expect(Option.map(ready, (event) => event.type)).toEqual(Option.some("ready"));
      }).pipe(Effect.provide(ServerLifecycleEvents.layer)),
  );
});
