import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it, vi } from "vite-plus/test";
import {
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  ProjectId,
} from "@t3tools/contracts/baseSchemas";
import { FORK_LOST_WORKTREE_FAILURE_CODE } from "@t3tools/contracts/forkWorktreeRecreate";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../config.ts";
import * as ForkWorktreeResume from "../fork/ForkWorktreeResume.ts";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";

const managedWorktreesDir = "/tmp/provider-turn-start-worktrees";
const realPaths = new Set([managedWorktreesDir, `${managedWorktreesDir}/project`]);

/** Starts a run on a thread whose worktree folder is missing, with routing reads failing after. */
function startWithMissingWorktree(
  worktreePath: string,
  prepareWorktree: ForkWorktreeResume.ForkWorktreeResume["Service"]["prepare"],
  branch: string | null = "feature/restore",
) {
  const threadId = ThreadId.make("thread_provider_turn_start_projection_failure");
  const runId = RunId.make("run_provider_turn_start_projection_failure");
  const attemptId = RunAttemptId.make("attempt_provider_turn_start_projection_failure");
  const rootNodeId = NodeId.make("node_provider_turn_start_projection_failure");
  const providerThreadId = ProviderThreadId.make(
    "provider_thread_provider_turn_start_projection_failure",
  );
  const providerSessionId = ProviderSessionId.make(
    "provider_session_provider_turn_start_projection_failure",
  );
  const messageId = MessageId.make("message_provider_turn_start_projection_failure");
  const checkpointScopeId = CheckpointScopeId.make(
    "checkpoint_scope_provider_turn_start_projection_failure",
  );
  const projection = {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project_provider_turn_start_projection_failure"),
      branch,
      worktreePath,
    },
    runs: [
      {
        id: runId,
        status: "starting",
        rootNodeId,
        activeAttemptId: attemptId,
        providerThreadId,
        userMessageId: messageId,
        ordinal: 2,
      },
    ],
    nodes: [{ id: rootNodeId, checkpointScopeId }],
    attempts: [{ id: attemptId }],
    providerThreads: [{ id: providerThreadId, providerSessionId }],
    providerTurns: [],
    messages: [{ id: messageId, text: "Continue", attachments: [] }],
    checkpointScopes: [{ id: checkpointScopeId }],
    contextHandoffs: [],
    contextTransfers: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const writeIfRunCurrent = vi.fn(
    (_request: Parameters<EventSink.EventSinkV2["Service"]["writeIfRunCurrent"]>[0]) =>
      Effect.succeed({ committed: true, storedEvents: [] } as never),
  );
  const startRootRun = vi.fn(() => Effect.void);
  const openSession = vi.fn(() => Effect.die("Provider must not open before setup succeeds"));
  const pruneWorktrees = vi.fn(() => Effect.void);
  let worktreeExists = false;
  const createWorktree = vi.fn(() =>
    Effect.sync(() => {
      worktreeExists = true;
      return {} as never;
    }),
  );
  const listLocalBranchNames = vi.fn(() => Effect.succeed(["feature/restore"]));
  const layer = ProviderTurnStart.layer.pipe(
    Layer.provide(
      Layer.succeed(ForkWorktreeResume.ForkWorktreeResume, { prepare: prepareWorktree }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread: () => Effect.succeed({ status: "no-script" }),
        }),
        Layer.mock(ThreadWorktreeRestore)({
          markSetupPending: () => Effect.void,
          pendingSetup: () => Effect.undefined,
          setupDone: () => Effect.void,
          runSetupOnce: (_worktreePath, setup) => setup,
        }),
        Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({}),
        Layer.mock(EventSink.EventSinkV2)({ writeIfRunCurrent }),
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        Layer.succeed(FileSystem.FileSystem, {
          exists: () => Effect.succeed(worktreeExists),
          // Not a git-annex worktree: its `.git` is no symlink.
          readLink: (target: string) =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "InvalidData",
                module: "FileSystem",
                method: "readLink",
                pathOrDescriptor: target,
              }),
            ),
          // No `.git` file to read, so no pending-submodules mark.
          readFileString: (target: string) =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "FileSystem",
                method: "readFileString",
                pathOrDescriptor: target,
              }),
            ),
          realPath: (target: string) =>
            realPaths.has(target)
              ? Effect.succeed(target)
              : Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "realPath",
                    pathOrDescriptor: target,
                  }),
                ),
        } as never),
        Path.layer,
        Layer.mock(ServerConfig.ServerConfig)({
          worktreesDir: managedWorktreesDir,
        } as ServerConfig.ServerConfig["Service"]),
        ServerSettings.layerTest(),
        Layer.mock(GitWorkflow.GitWorkflowService)({
          pruneWorktrees,
          createWorktree,
          listLocalBranchNames,
          findSavedWorktreeHead: () => Effect.succeed(null),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () =>
            Effect.succeedSome({ workspaceRoot: "/tmp/provider-turn-start-project" } as never),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: () =>
            Effect.succeedSome({ workspaceRoot: "/tmp/provider-turn-start-project" } as never),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(projection),
          getTurnStartContext: () =>
            Effect.succeed({
              ...projection,
              routableSubagents: [],
              omittedCompletedRuns: false,
              hasConversation: projection.messages.some(
                (m) =>
                  m.role === "user" &&
                  (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
              ),
            }),
          getInheritedBackgroundTurnItems: () =>
            Effect.fail(
              new ProjectionStore.ProjectionStoreReadError({
                threadId,
                cause: "simulated inherited-background projection failure",
              }),
            ),
          getThread: () => Effect.succeed(projection.thread),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ open: openSession }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          tryHandlePromptCommand: () => Effect.succeed(false),
        }),
        Layer.mock(RunExecutionService.RunExecutionServiceV2)({ startRootRun }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({}),
        Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({ persisted: () => {} }),
        layerNoTaskFolders,
        DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
        BackgroundCompactionService.layer,
      ),
    ),
  );

  // A retrying attempt returns its error; the final attempt settles the run instead.
  const start = () =>
    Effect.gen(function* () {
      return yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2)
        .start({ threadId, runId, willRetry: true })
        .pipe(Effect.flip);
    }).pipe(Effect.provide(layer), Effect.runPromise);
  const startAttempt = (willRetry: boolean) =>
    Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({
        threadId,
        runId,
        willRetry,
      });
    }).pipe(Effect.provide(layer), Effect.runPromiseExit);
  return {
    start,
    startAttempt,
    writeIfRunCurrent,
    pruneWorktrees,
    createWorktree,
    startRootRun,
    openSession,
  };
}

it("does not open a provider or start a turn when setup fails, and preserves its error", async () => {
  const cwd = `${managedWorktreesDir}/project/feature-restore`;
  const failure = new ForkWorktreeResume.WorktreeResumeError({
    cwd,
    reason: "Project setup exited with code 7.",
  });
  const harness = startWithMissingWorktree(cwd, () => Effect.fail(failure));
  const error = await harness.start();
  expect(error.cause).toBe(failure);
  expect(failure.message).toContain("setup exited with code 7");
  expect(harness.openSession).not.toHaveBeenCalled();
  expect(harness.startRootRun).not.toHaveBeenCalled();
  expect(harness.pruneWorktrees).not.toHaveBeenCalled();
  expect(harness.createWorktree).not.toHaveBeenCalled();
});

// The last case fails in a projection read after preparation.
it.each([
  {
    prepare: true,
    title: "Couldn't restore thread workspace",
    message: "not the expected worktree",
    code: FORK_LOST_WORKTREE_FAILURE_CODE,
  },
  // A scratch thread has no branch and no repository to recreate a worktree in.
  {
    prepare: true,
    branch: null,
    title: "Couldn't restore thread workspace",
    message: "not the expected worktree",
    code: null,
  },
  {
    prepare: false,
    title: "Couldn't read thread state",
    message: "simulated inherited-background projection failure",
    code: null,
  },
])("fails the run with its reason on the last attempt: $title, code $code", async (expected) => {
  const cwd = `${managedWorktreesDir}/project/feature-restore`;
  const failure = new ForkWorktreeResume.WorktreeResumeError({
    cwd,
    reason: "The saved path is not the expected worktree; it was left untouched.",
  });
  const harness = startWithMissingWorktree(
    cwd,
    () => (expected.prepare ? Effect.fail(failure) : Effect.void),
    expected.branch,
  );
  expect((await harness.startAttempt(true))._tag).toBe("Failure");
  expect(harness.writeIfRunCurrent).not.toHaveBeenCalled();

  await harness.startAttempt(false);
  const events = harness.writeIfRunCurrent.mock.calls.flatMap(([request]) => request.events);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "run.updated",
      payload: expect.objectContaining({ status: "failed" }),
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "turn-item.updated",
      payload: expect.objectContaining({
        type: "error",
        title: expected.title,
        failure: expect.objectContaining({
          message: expect.stringContaining(expected.message),
          code: expected.code,
        }),
      }),
    }),
  );
  expect(harness.openSession).not.toHaveBeenCalled();
});

it("runs fork worktree setup before startup takes the workspace lease", async () => {
  const cwd = `${managedWorktreesDir}/project/feature-restore`;
  // Setup opens a terminal, and a terminal takes this lease. Inside startup's lease it would wait forever.
  let setupGotLease = false;
  const harness = startWithMissingWorktree(cwd, () =>
    withWorkspaceLease(cwd, Effect.void).pipe(
      Effect.timeoutOption("1 second"),
      Effect.map((result) => {
        setupGotLease = result._tag === "Some";
      }),
    ),
  );
  await harness.start();
  expect(setupGotLease).toBe(true);
});
