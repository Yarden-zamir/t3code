/**
 * Fork: installs fork releases through the upstream self-update of a `t3 service install` server.
 * With `forkUpdateMode` "automatic", a check every 5 minutes installs when no turn, background shell or
 * terminal thread program runs. A program holds it at most TERMINAL_HOLD_MAX, gets a notice, and
 * the update installs TERMINAL_HOLD_NOTICE_LEAD later. The desktop app asks with `mayInstall`.
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ForkUpdateMayInstallInput,
  TERMINAL_THREAD_INSTANCE_ID,
  TERMINAL_UPDATE_HOLD_MAX_HOURS,
} from "@t3tools/contracts/forkTerminalThreads";
import type { ServerLifecycleStreamEvent } from "@t3tools/contracts/server";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as SqlClient from "effect/sql/SqlClient";

import * as HostProcess from "@t3tools/shared/HostProcess";

import packageJson from "../../package.json" with { type: "json" };
import { pinnedRuntimePaths } from "../cloud/pinnedRuntime.ts";
import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import { parseServiceState, SERVICE_STATE_FILE } from "../cloud/serviceProtocol.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServerConfig from "../config.ts";
import * as BackgroundNetwork from "./BackgroundNetwork.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { relinkLaunchers } from "./forkLaunchers.ts";
import { type ForkUpdateChannel, newerForkRelease } from "./forkReleases.ts";

// Each check reads the GitHub release index once. Unauthenticated, GitHub
// allows 60 requests an hour for each address.
const CHECK_INTERVAL = Duration.minutes(5);

/**
 * A program in a terminal thread holds an update at most this long, counted from the first
 * check that finds a newer release. Builds and test runs end well within it, so they never lose
 * their work. A dev server or a CLI agent left open runs for days, and without a maximum the
 * machine would stay on an old release. Six hours lets a machine update on the same day.
 */
export const TERMINAL_HOLD_MAX = Duration.hours(TERMINAL_UPDATE_HOLD_MAX_HOURS);
/** The time between the notice in each held terminal and the update. */
export const TERMINAL_HOLD_NOTICE_LEAD = Duration.minutes(10);

const TERMINAL_HOLD_NOTICE =
  "\r\n[T3 Code] A newer T3 Code waits for this program. In about 10 minutes it installs, " +
  "the server restarts and this program ends.\r\n";

export type TerminalHold = { readonly since: number; readonly noticedAt: number | null } | null;

/** One check with a newer release and no agent work: install, wait, or print the notice. */
export function nextTerminalHold(
  hold: TerminalHold,
  terminalProgramsRun: boolean,
  nowMs: number,
): { readonly action: "install" | "wait" | "notify"; readonly hold: TerminalHold } {
  if (!terminalProgramsRun) return { action: "install", hold: null };
  if (hold === null) return { action: "wait", hold: { since: nowMs, noticedAt: null } };
  if (nowMs - hold.since < Duration.toMillis(TERMINAL_HOLD_MAX)) return { action: "wait", hold };
  if (hold.noticedAt === null) return { action: "notify", hold: { ...hold, noticedAt: nowMs } };
  if (nowMs - hold.noticedAt < Duration.toMillis(TERMINAL_HOLD_NOTICE_LEAD)) {
    return { action: "wait", hold };
  }
  return { action: "install", hold: null };
}

export class ForkUpdateError extends Schema.TaggedError<ForkUpdateError>()("ForkUpdateError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

/**
 * The first "ready" lifecycle event, from the snapshot or a later publish. It subscribes before it
 * reads the snapshot, so a publish between the two is not lost. None when the stream ends first.
 */
export const firstReadyEvent = Effect.fn("ForkUpdates.firstReadyEvent")(function* (
  lifecycle: ServerLifecycleEvents.ServerLifecycleEvents["Service"],
) {
  const live = yield* Queue.unbounded<ServerLifecycleStreamEvent, Cause.Done>();
  yield* Stream.runIntoQueue(lifecycle.stream, live).pipe(
    Effect.forkScoped({ startImmediately: true }),
  );
  const snapshot = yield* lifecycle.snapshot;
  return yield* Stream.concat(Stream.fromIterable(snapshot.events), Stream.fromQueue(live)).pipe(
    Stream.filter((event) => event.type === "ready"),
    Stream.runHead,
  );
}, Effect.scoped);

export class ForkUpdates extends Context.Service<
  ForkUpdates,
  {
    /** This server runs as the background service, so it installs fork releases itself. */
    readonly available: boolean;
    /** The machine map `installUpdate` command. The result has the shape of the desktop result. */
    readonly install: (input: {
      readonly whenIdle: boolean;
    }) => Effect.Effect<{ readonly version: string; readonly whenIdle: boolean }, ForkUpdateError>;
    /**
     * Whether the desktop app may restart this server now, with the rules of the headless update.
     * It prints the notice in held terminals.
     */
    readonly mayInstall: (input: ForkUpdateMayInstallInput) => Effect.Effect<boolean>;
    /** K-717: the release feed that updates follow, from the T3 card. Nightly until kitshn says. */
    readonly setChannel: (channel: ForkUpdateChannel) => Effect.Effect<void>;
  }
>()("t3/fork/ForkUpdates") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
  const selfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const terminals = yield* TerminalManager.TerminalManager;
  const settings = yield* ServerSettings.ServerSettingsService;
  const backgroundNetwork = yield* BackgroundNetwork.make;
  const httpClient = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const lifecycle = yield* ServerLifecycleEvents.ServerLifecycleEvents;
  const scope = yield* Effect.scope;
  const sql = yield* SqlClient.SqlClient;

  const available = config.mode !== "desktop" && launcher.managed;
  // The machine map asked for an install at the next idle check.
  const installWhenIdle = yield* Ref.make(false);
  const headlessHold = yield* Ref.make<TerminalHold>(null);

  const channel = yield* Ref.make<ForkUpdateChannel>("nightly");
  const newerRelease = Ref.get(channel).pipe(
    Effect.flatMap((current) => newerForkRelease(httpClient, packageJson.version, current)),
    Effect.mapError((error) => new ForkUpdateError({ reason: error.message })),
  );

  // Terminals that run a program. The restart kills a program in a terminal thread, and nothing
  // wakes it again, so such a program holds the update up to TERMINAL_HOLD_MAX. A multiplexer
  // would keep the program through a restart.
  const busyTerminals = yield* Ref.make<ReadonlyMap<string, TerminalSummary>>(new Map());
  const keyOf = (terminal: { threadId: string; terminalId: string }) =>
    `${terminal.threadId}\u0000${terminal.terminalId}`;
  const unsubscribeTerminals = yield* terminals.subscribeMetadata((event) =>
    Ref.update(busyTerminals, (current) => {
      const next = new Map(current);
      if (event.type === "snapshot") {
        next.clear();
        for (const terminal of event.terminals) next.set(keyOf(terminal), terminal);
      } else if (event.type === "upsert") {
        next.set(keyOf(event.terminal), event.terminal);
      } else {
        next.delete(keyOf(event));
      }
      return next;
    }),
  );
  yield* Effect.addFinalizer(() => Effect.sync(unsubscribeTerminals));

  // A background shell blocks: the restart kills it and recovery wakes the thread. Limit: a shell
  // that never ends, such as a dev server, blocks auto-update. Revisit if updates stall on those.
  // Other tasks do not block. Pull request watches survive a restart, and the restart continuation
  // resumes native subagents and awaited monitors. They run for hours, so waiting holds updates.
  const busyPrograms = Ref.get(busyTerminals).pipe(
    Effect.map((running) =>
      [...running.values()].filter(
        (terminal) => terminal.hasRunningSubprocess && terminal.status === "running",
      ),
    ),
  );
  // Every thread that can have a running turn or background shell, from partial indexes. The
  // shells of only these threads decide, so a question costs the same with a long history.
  const candidateThreadIds = sql<{ readonly thread_id: ThreadId }>`
    SELECT thread_id FROM orchestration_v2_projection_runs
    WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
    UNION
    SELECT thread_id FROM orchestration_v2_projection_turn_items
      INDEXED BY orchestration_v2_projection_turn_items_shell_pending_idx
    WHERE type IN ('command_execution', 'dynamic_tool', 'subagent')
      AND status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
    UNION
    SELECT provider_thread.thread_id
    FROM orchestration_v2_projection_provider_threads provider_thread
    WHERE provider_thread.thread_id IS NOT NULL
      AND CASE WHEN json_valid(provider_thread.payload_json)
        THEN json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
        ELSE 0 END
  `;
  const runningWork = Effect.gen(function* () {
    const programs = yield* busyPrograms;
    const candidates = new Set([
      ...(yield* candidateThreadIds).map((row) => row.thread_id),
      ...programs.map((terminal) => ThreadId.make(terminal.threadId)),
    ]);
    if (candidates.size === 0) return { agents: false, terminalPrograms: [] };
    const snapshot = yield* threads.getShellSnapshot({ threadIds: [...candidates] });
    const terminalThreadIds = new Set<string>(
      snapshot.threads
        .filter((thread) => thread.providerInstanceId === TERMINAL_THREAD_INSTANCE_ID)
        .map((thread) => thread.id),
    );
    return {
      agents: snapshot.threads.some(
        (thread) =>
          thread.activeRunId !== null ||
          (thread.pendingBackgroundTasks ?? []).some((task) => task.kind === "command"),
      ),
      terminalPrograms: programs.filter((terminal) => terminalThreadIds.has(terminal.threadId)),
    };
  }).pipe(Effect.orElseSucceed(() => ({ agents: true, terminalPrograms: [] })));
  const printHoldNotices = (programs: ReadonlyArray<TerminalSummary>) =>
    Effect.forEach(
      programs,
      (terminal) =>
        terminals.forkPrintNotice({
          threadId: terminal.threadId,
          terminalId: terminal.terminalId,
          text: TERMINAL_HOLD_NOTICE,
        }),
      { discard: true },
    );

  // The launcher records the last update. A version that rolled back or failed
  // is not tried again, so a broken release does not cause a restart loop.
  const lastFailedVersion = fs
    .readFileString(path.join(config.baseDir, "runtime", SERVICE_STATE_FILE))
    .pipe(
      Effect.map((text) => {
        const update = parseServiceState(text)?.update;
        return update?.status === "rolled-back" || update?.status === "failed"
          ? update.targetVersion
          : null;
      }),
      Effect.orElseSucceed(() => null),
    );

  // On success the launcher replaces this process with the new version.
  const runUpdate = (version: string) =>
    selfUpdate.update({ targetVersion: version }).pipe(
      Effect.tap(() => Effect.logInfo("Fork update handed to the service launcher.", { version })),
      Effect.catch((error) =>
        Effect.logWarning("Fork update failed.", { version, reason: error.reason }),
      ),
    );

  const check = Effect.gen(function* () {
    const { forkUpdateMode } = yield* settings.getSettings;
    // "Install when idle" is a user action; only the automatic mode is background contact.
    const whenIdle = yield* Ref.get(installWhenIdle);
    if (!(forkUpdateMode === "automatic" || whenIdle)) return;
    if (!whenIdle && !(yield* backgroundNetwork.allows("appUpdates"))) return;
    const work = yield* runningWork;
    if (work.agents) return;
    const version = yield* newerRelease;
    if (version === undefined) {
      yield* Ref.set(installWhenIdle, false);
      yield* Ref.set(headlessHold, null);
      return;
    }
    if (version === (yield* lastFailedVersion)) return;
    const step = nextTerminalHold(
      yield* Ref.get(headlessHold),
      work.terminalPrograms.length > 0,
      yield* Clock.currentTimeMillis,
    );
    yield* Ref.set(headlessHold, step.hold);
    if (step.action === "notify") yield* printHoldNotices(work.terminalPrograms);
    if (step.action === "install") yield* runUpdate(version);
  }).pipe(Effect.catchCause((cause) => Effect.logWarning("Fork update check failed.", { cause })));

  if (available) {
    yield* check.pipe(Effect.repeat(Schedule.spaced(CHECK_INTERVAL)), Effect.forkScoped);
    // "ready" follows the launcher's commit, so this runtime is the active one from then on. The
    // layer builds before startup publishes "ready".
    yield* firstReadyEvent(lifecycle).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed([]),
          onSome: () =>
            relinkLaunchers({
              baseDir: config.baseDir,
              entryPath: pinnedRuntimePaths(path, config.baseDir, packageJson.version, platform)
                .entryPath,
            }),
        }),
      ),
      Effect.tap((relinked) =>
        relinked.length === 0
          ? Effect.void
          : Effect.logInfo("Pointed the t3 launchers at this version.", { relinked }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not point the t3 launchers at this version.", { cause }),
      ),
      Effect.forkScoped,
    );
  }

  const install: ForkUpdates["Service"]["install"] = Effect.fn("ForkUpdates.install")(function* ({
    whenIdle,
  }) {
    if (!available) {
      return yield* new ForkUpdateError({
        reason: "This server does not run as the T3 Code background service.",
      });
    }
    const version = yield* newerRelease;
    if (version === undefined) {
      return yield* new ForkUpdateError({
        reason: `No fork release is newer than ${packageJson.version}.`,
      });
    }
    if (whenIdle) {
      yield* Ref.set(installWhenIdle, true);
    } else {
      // Reply first: the update ends this process.
      yield* runUpdate(version).pipe(Effect.forkIn(scope));
    }
    return { version, whenIdle };
  });

  const desktopHold = yield* Ref.make<TerminalHold>(null);
  const mayInstall: ForkUpdates["Service"]["mayInstall"] = Effect.fn("ForkUpdates.mayInstall")(
    function* ({ heldSince, automatic }) {
      if (automatic) {
        if ((yield* settings.getSettings).forkUpdateMode !== "automatic") return false;
        if (!(yield* backgroundNetwork.allows("appUpdates"))) return false;
      }
      const work = yield* runningWork;
      if (work.agents) return false;
      const programsRun = work.terminalPrograms.length > 0;
      // The hold keeps counting from `heldSince` when programs stop and start again.
      const started: TerminalHold = { since: heldSince, noticedAt: null };
      const current = yield* Ref.get(desktopHold);
      const hold = programsRun && current?.since === heldSince ? current : started;
      const step = nextTerminalHold(hold, programsRun, yield* Clock.currentTimeMillis);
      yield* Ref.set(desktopHold, step.hold ?? hold);
      if (step.action === "notify") yield* printHoldNotices(work.terminalPrograms);
      return step.action === "install";
    },
    // A failed check holds, as `runningWork` does: an update must not end a program.
    Effect.catchCause((cause) =>
      Effect.logWarning("Fork desktop update check failed.", { cause }).pipe(Effect.as(false)),
    ),
  );

  return ForkUpdates.of({
    available,
    install,
    mayInstall,
    setChannel: Effect.fn("ForkUpdates.setChannel")(function* (next) {
      yield* Ref.set(channel, next);
    }),
  });
});

export const layer = Layer.effect(ForkUpdates, make);
