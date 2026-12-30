import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TaskFolders from "../workspace/TaskFolders.ts";

const projectId = ProjectId.make("project:launch-test");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;
const project = {
  id: projectId,
  title: "Project",
  workspaceRoot: "/repo",
  repositoryIdentity: null,
  faviconPath: null,
  defaultModelSelection: modelSelection,
  defaultThreadEnvMode: null,
  scripts: [],
  createdAt: "2026-06-20T00:00:00.000Z",
  updatedAt: "2026-06-20T00:00:00.000Z",
  deletedAt: null,
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

interface HarnessOptions {
  readonly managedFolders?: Layer.Layer<ManagedProjectFolders.ManagedProjectFolders>;
  readonly hasCommit?: GitWorkflow.GitWorkflowService["Service"]["hasCommit"];
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly taskFolders?: Partial<TaskFolders.TaskFolders["Service"]>;
  readonly git?: Partial<GitWorkflow.GitWorkflowService["Service"]>;
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
}

function makeHarness(options: HarnessOptions = {}) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([adapter]);
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-launch" },
    layerRegistry,
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const layerServerSettings = ServerSettings.layerTest(options.serverSettings);
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase));
  const layerThreadManagement = ThreadManagement.layer.pipe(
    Layer.provide(layerOrchestrator),
    Layer.provide(layerServerSettings),
    Layer.provide(layerReceipts),
  );
  const createWorktree = vi.fn<GitWorkflow.GitWorkflowService["Service"]["createWorktree"]>(
    (input) =>
      Effect.succeed({
        worktree: { path: "/repo-worktrees/feature", refName: input.newRefName, headSha: "abc" },
      } as never),
  );
  const runSetup = vi.fn<
    ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"]
  >(options.runSetup ?? (() => Effect.succeed({ status: "no-script" as const })));
  const removeWorktree = vi.fn<GitWorkflow.GitWorkflowService["Service"]["removeWorktree"]>(
    () => Effect.void,
  );
  const closeTerminal = vi.fn<TerminalManager.TerminalManager["Service"]["close"]>(
    () => Effect.void,
  );
  const generateBranchName = vi.fn<TextGeneration.TextGeneration["Service"]["generateBranchName"]>(
    () => Effect.succeed({ branch: "generated-branch" }),
  );
  const layerExternalServices = Layer.mergeAll(
    WorktreeSetupTracker.layer,
    Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
    Layer.mock(TerminalManager.TerminalManager)({ close: closeTerminal }),
    Layer.mock(CheckpointStore.CheckpointStore)({ isGitRepository: () => Effect.succeed(true) }),
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
      getByWorkspaceRoot: () => Effect.succeedSome(project),
    }),
    Layer.mock(GitWorkflow.GitWorkflowService)({
      createWorktree,
      renameBranch: (input) => Effect.succeed({ branch: input.newBranch }),
      fetchWorktreeBaseCommit: () =>
        Effect.succeed({ commitSha: "remote-main-sha", remoteRefName: "origin/main" }),
      prepareWorktreeCheckout: () => Effect.succeed(Effect.succeed(null)),
      hasCommit: options.hasCommit ?? (() => Effect.succeed(false)),
      isOutsideRepository: () => Effect.succeed(false),
      repositoryRoot: () => Effect.succeed(project.workspaceRoot),
      currentBranch: () => Effect.succeed(null),
      resolveWorktreeBaseRemote: () => Effect.succeed({ remoteName: "origin", branchName: "main" }),
      resolvePrimaryRemoteName: () => Effect.succeed("origin"),
      resolveDefaultBranchName: () => Effect.succeed("main"),
      remoteExists: () => Effect.succeed(true),
      remoteBranchExists: () => Effect.succeed(true),
      removeWorktree,
      ...options.git,
    }),
    Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
      runForThread: runSetup,
    }),
    Layer.mock(TextGeneration.TextGeneration)({
      generateThreadTitle: () => Effect.succeed({ title: "Generated title" }),
      generateBranchName,
    }),
    layerServerSettings,
    ProviderRegistryMock.layer(),
    Layer.mock(TaskFolders.TaskFolders)({
      plan: () => Effect.succeed(null),
      ...options.taskFolders,
    }),
    options.managedFolders ??
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: () => Effect.succeed(false),
        folderForThread: () => Effect.succeedNone,
      }),
  );
  const layerLaunch = ThreadLaunch.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerExternalServices,
        layerThreadManagement,
        layerReceipts,
        layerOrchestrator,
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
        NodeServices.layer,
        IdAllocator.layer,
      ),
    ),
  );
  return {
    // The same layer as the launch service gets, so a test reads the tracker that it writes.
    layer: Layer.mergeAll(
      layerLaunch,
      layerThreadManagement,
      layerDatabase,
      WorktreeSetupTracker.layer,
    ).pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom)),
    createWorktree,
    generateBranchName,
    runSetup,
    removeWorktree,
    closeTerminal,
  };
}

function launchInput(input: {
  readonly command: string;
  readonly thread: string;
  readonly message?: string;
  readonly workspace?: ThreadLaunch.ThreadLaunchWorkspaceStrategy;
}) {
  return {
    commandId: CommandId.make(input.command),
    threadId: ThreadId.make(input.thread),
    projectId,
    title: "New thread",
    modelSelection,
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    workspaceStrategy: input.workspace ?? { type: "root" as const },
    ...(input.message === undefined
      ? {}
      : {
          initialMessage: {
            messageId: MessageId.make(`${input.message}:id`),
            text: input.message,
            attachments: [],
          },
        }),
    createdBy: "user" as const,
    creationSource: "web" as const,
  };
}

/** Settles once preparation releases the run, or fails it. */
const preparationSettled = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    yield* threads.streamStoredEventsFrom({ threadId }).pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "run.updated" &&
          (stored.commandId?.endsWith(":release") === true ||
            stored.event.payload.status === "failed"),
      ),
      Stream.runHead,
    );
    return yield* threads.getThreadProjection(threadId);
  });

it.effect.each([
  { name: "Scratch in a folder of its own", scratchFolder: Option.some("/scratch/folder") },
  { name: "another project in the project folder", scratchFolder: Option.none<string>() },
])("runs a worktree request outside a repository: $name", (testCase) =>
  Effect.gen(function* () {
    // Only `projectId` stands in for the Scratch project here.
    const harness = makeHarness({
      git: { isOutsideRepository: () => Effect.succeed(true) },
      managedFolders: Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: () => Effect.succeed(Option.isSome(testCase.scratchFolder)),
        folderForThread: () => Effect.succeed(testCase.scratchFolder),
      }),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:non-repository-worktree",
          thread: "thread:launch:non-repository-worktree",
          message: "Summarize my day",
          workspace: { type: "worktree", baseRef: "main", startFromOrigin: true },
        }),
      );
      const settled = yield* preparationSettled(launched.threadId);
      // The project folder case runs in the main checkout, where upstream skips the setup action.
      if (Option.isSome(testCase.scratchFolder)) {
        assert.equal(
          harness.runSetup.mock.calls[0]?.[0]?.worktreePath,
          testCase.scratchFolder.value,
        );
      }
      assert.equal(harness.createWorktree.mock.calls.length, 0);
      assert.equal(settled.thread.worktreePath, Option.getOrNull(testCase.scratchFolder));
      // Only the project folder case differs from the request in a way to report.
      const notices = (yield* threads.getThreadRecords(launched.threadId, [
        "turnItems",
      ])).turnItems.filter((item) => item.type === "system_notice");
      assert.equal(notices.length, Option.isSome(testCase.scratchFolder) ? 0 : 1);
      assert.equal(
        harness.runSetup.mock.calls.length,
        Option.isSome(testCase.scratchFolder) ? 1 : 0,
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each([
  { name: "refuses", scratch: false },
  // The launch gives it a Scratch thread folder.
  { name: "leaves Scratch to the launch for", scratch: true },
])("$name a new worktree in a folder outside any repository", (testCase) =>
  Effect.gen(function* () {
    const harness = makeHarness({
      hasCommit: () => Effect.succeed(true),
      git: { isOutsideRepository: () => Effect.succeed(true) },
      managedFolders: Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: () => Effect.succeed(testCase.scratch),
      }),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const check = launches.checkWorktreeBase({
        projectId,
        workspaceStrategy: { type: "worktree", baseRef: "main" },
      });
      if (testCase.scratch) return yield* check;
      assert.deepInclude(yield* check.pipe(Effect.flip), {
        _tag: "ThreadLaunchNotRepositoryError",
        projectId,
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("names the branch from the message before creating a templated worktree", () =>
  Effect.gen(function* () {
    const harness = makeHarness({
      serverSettings: { worktreePathTemplate: "{repoDir}/{branchLeaf}" },
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:template-branch",
          thread: "thread:launch:template-branch",
          message: "Fix the sidebar flicker",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* preparationSettled(launched.threadId);
      const [input, options] = harness.createWorktree.mock.calls[0] ?? [];
      assert.equal(input?.newRefName, "t3/fix-the-sidebar-flicker");
      assert.equal(options?.pickFreeName, true);
      assert.equal(harness.generateBranchName.mock.calls.length, 0);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("refuses a new worktree whose branch already exists", () =>
  Effect.gen(function* () {
    const harness = makeHarness({
      hasCommit: () => Effect.succeed(true),
      git: { listLocalBranchNames: () => Effect.succeed(["main", "docs/taken"]) },
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const error = yield* launches
        .checkWorktreeBase({
          projectId,
          workspaceStrategy: { type: "worktree", baseRef: "main", branch: "docs/taken" },
        })
        .pipe(Effect.flip);
      assert.deepInclude(error, {
        _tag: "ThreadLaunchBranchExistsError",
        projectId,
        branch: "docs/taken",
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("leaves a temporary branch that a branch blocks to the launch, which flattens it", () =>
  Effect.gen(function* () {
    const harness = makeHarness({
      hasCommit: () => Effect.succeed(true),
      git: { listLocalBranchNames: () => Effect.succeed(["main", "t3"]) },
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      yield* launches.checkWorktreeBase({
        projectId,
        workspaceStrategy: { type: "worktree", baseRef: "main", branch: "t3/0123abcd" },
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("an agent's launch never starts work above the modes it asks for", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    // The first launch, at full access, creates the thread without a message.
    const created = yield* launches.launch(
      launchInput({ command: "command:launch:narrowed-retry", thread: "thread:narrowed" }),
    );
    // The same key comes back from a narrower agent, now carrying a message,
    // as a retry or a concurrent launch that lost the create would.
    const failed = yield* launches
      .launch({
        ...launchInput({
          command: "command:launch:narrowed-retry",
          thread: "thread:narrowed",
          message: "Run this",
        }),
        runtimeMode: "approval-required",
        interactionMode: "plan",
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(Effect.flip);
    if (failed._tag !== "ThreadLaunchError") {
      assert.fail(`expected ThreadLaunchError, got ${failed._tag}`);
    }
    assert.equal(failed.operation, "dispatch-message");
    const projection = yield* threads.getThreadProjection(created.threadId);
    assert.equal(projection.runs.length, 0);
    assert.equal(projection.messages.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

// The new worktree of a draft in Terminal mode, which has no thread yet.
const draftSetupStarted = (
  async: boolean,
  completion: Effect.Effect<{ exitCode: number | null; durationMs: number }>,
) =>
  Effect.succeed({
    status: "started" as const,
    async,
    scriptId: "setup",
    scriptName: "Setup",
    scriptCommand: "vp install",
    terminalId: "setup-setup",
    cwd: "/repo-worktrees/feature",
    completion,
  });

it.effect("prepares a draft worktree from origin and starts its setup script", () =>
  Effect.gen(function* () {
    const fetchBase = vi.fn<GitWorkflow.GitWorkflowService["Service"]["fetchWorktreeBaseCommit"]>(
      () => Effect.succeed({ commitSha: "remote-main-sha", remoteRefName: "origin/main" }),
    );
    const harness = makeHarness({
      // A local main exists, so only the worktree creation fetches the remote base.
      hasCommit: ({ refName }) => Effect.succeed(refName === "main"),
      git: { fetchWorktreeBaseCommit: fetchBase },
      runSetup: () => draftSetupStarted(true, Effect.never),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const threadId = ThreadId.make("thread:draft-worktree");
      const prepared = yield* launches.prepareDraftWorktree({
        projectId,
        threadId,
        baseRef: "main",
        startFromOrigin: true,
      });
      assert.equal(prepared.worktreePath, "/repo-worktrees/feature");
      assert.match(prepared.branch ?? "", /^t3\//u);
      assert.equal(fetchBase.mock.calls.length, 1);
      assert.equal(harness.createWorktree.mock.calls[0]?.[0].refName, "remote-main-sha");
      assert.deepEqual(
        harness.runSetup.mock.calls.map(([input]) => [input.threadId, input.worktreePath]),
        [[threadId, "/repo-worktrees/feature"]],
      );
      assert.deepEqual(
        (yield* tracker.get(threadId))?.stages.map((stage) => [stage.id, stage.status]),
        [
          ["fetch", "done"],
          ["checkout", "done"],
          ["submodules", "skipped"],
          ["setup-script", "running"],
        ],
      );
      assert.isEmpty(harness.removeWorktree.mock.calls);
      assert.isNull(yield* threads.getThreadShell(threadId));
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("removes a draft worktree whose setup script fails", () => {
  const harness = makeHarness({
    runSetup: () => draftSetupStarted(false, Effect.succeed({ exitCode: 1, durationMs: 1 })),
    git: { hasRefNamed: () => Effect.succeed(true) },
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    const threadId = ThreadId.make("thread:draft-worktree-setup-fails");
    const failure = yield* launches
      .prepareDraftWorktree({ projectId, threadId, baseRef: "main", startFromOrigin: false })
      .pipe(Effect.flip);
    assert.match(ThreadLaunch.failureDetail(failure), /Setup script exited with 1/u);
    assert.deepEqual(
      harness.removeWorktree.mock.calls.map(([input]) => input.path),
      ["/repo-worktrees/feature"],
    );
    assert.deepEqual(
      harness.closeTerminal.mock.calls.map(([input]) => [input.threadId, input.terminalId]),
      [[threadId, "setup-setup"]],
    );
    assert.equal((yield* tracker.get(threadId))?.phase, "failed");
  }).pipe(Effect.provide(harness.layer));
});

it.effect("gives a draft worktree the repositories that the draft chose", () => {
  const repositories = [{ path: "/repo/api" }];
  const planned: Array<unknown> = [];
  const harness = makeHarness({
    taskFolders: {
      plan: (input) =>
        Effect.sync(() => {
          planned.push(input.repositories);
          return null;
        }),
    },
    hasCommit: () => Effect.succeed(true),
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    yield* launches.prepareDraftWorktree({
      projectId,
      threadId: ThreadId.make("thread:draft-worktree-repositories"),
      baseRef: "HEAD",
      startFromOrigin: false,
      repositories,
    });
    assert.isNotEmpty(planned);
    for (const chosen of planned) assert.deepEqual(chosen, repositories);
  }).pipe(Effect.provide(harness.layer));
});

const draftOf = (threadId: ThreadId, path: string) => ({
  projectId,
  threadId,
  baseRef: "HEAD",
  startFromOrigin: false,
  repositories: [{ path }],
});
/** The first progress of a preparation, so that a test needs no wait for time. */
const started = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    yield* tracker.stream({ threadId }).pipe(
      Stream.filter((setup) => setup?.phase === "running"),
      Stream.runHead,
    );
    return tracker;
  });

it.effect("two clients that prepare the same draft get one worktree", () => {
  const checkout = Deferred.makeUnsafe<void>();
  const harness = makeHarness({ hasCommit: () => Effect.succeed(true) });
  harness.createWorktree.mockImplementation((input) =>
    Deferred.await(checkout).pipe(
      Effect.as({
        worktree: { path: "/repo-worktrees/feature", refName: input.newRefName, headSha: "abc" },
      } as never),
    ),
  );
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threadId = ThreadId.make("thread:draft-two-clients");
    const api = draftOf(threadId, "/repo/api");
    const first = yield* launches.prepareDraftWorktree(api).pipe(Effect.forkChild);
    yield* started(threadId);
    const second = yield* launches
      .prepareDraftWorktree({ ...api })
      .pipe(Effect.forkChild({ startImmediately: true }));
    const refused = yield* launches
      .prepareDraftWorktree(draftOf(threadId, "/repo/web"))
      .pipe(Effect.flip);
    assert.match(
      ThreadLaunch.failureDetail(refused),
      /already preparing a worktree for api\. Cancel it first\./u,
    );
    // A client that leaves does not end the preparation of the other one.
    yield* Fiber.interrupt(first);
    yield* Deferred.succeed(checkout, undefined);
    assert.equal((yield* Fiber.join(second)).worktreePath, "/repo-worktrees/feature");
    assert.equal(harness.createWorktree.mock.calls.length, 1);
    assert.isEmpty(harness.removeWorktree.mock.calls);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a repository check that hangs can be cancelled, and the draft prepared again", () => {
  let hangs = true;
  const harness = makeHarness({
    hasCommit: () => Effect.suspend(() => (hangs ? Effect.never : Effect.succeed(true))),
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threadId = ThreadId.make("thread:draft-check-hangs");
    const draft = { projectId, threadId, baseRef: "main", startFromOrigin: false };
    const waiting = yield* launches.prepareDraftWorktree(draft).pipe(Effect.forkChild);
    const tracker = yield* started(threadId);
    assert.isTrue(yield* tracker.cancel(threadId));
    const exit = yield* Fiber.await(waiting);
    assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
    assert.equal((yield* tracker.get(threadId))?.phase, "cancelled");
    hangs = false;
    // Other choices are fine too, because nothing runs any more.
    yield* launches.prepareDraftWorktree({ ...draft, baseRef: "release" });
    assert.equal(harness.createWorktree.mock.calls.length, 1);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a draft can be prepared again after the checkout failed", () => {
  const harness = makeHarness({ hasCommit: () => Effect.succeed(true) });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    const threadId = ThreadId.make("thread:draft-again");
    const draft = { projectId, threadId, baseRef: "main", startFromOrigin: false };
    harness.createWorktree.mockImplementationOnce(() => Effect.die("no space left"));
    const failure = yield* launches.prepareDraftWorktree(draft).pipe(Effect.exit);
    assert.isTrue(Exit.isFailure(failure));
    assert.equal((yield* tracker.get(threadId))?.phase, "failed");
    yield* launches.prepareDraftWorktree(draft);
    assert.equal(harness.createWorktree.mock.calls.length, 2);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a request that ends right after its reservation leaves the draft free", () => {
  const harness = makeHarness({ hasCommit: () => Effect.succeed(true) });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threadId = ThreadId.make("thread:draft-gone-at-once");
    const gone = yield* launches
      .prepareDraftWorktree(draftOf(threadId, "/repo/api"))
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* Fiber.interrupt(gone);
    // Other choices, which a reservation that is left behind refuses.
    yield* launches.prepareDraftWorktree(draftOf(threadId, "/repo/web"));
  }).pipe(Effect.provide(harness.layer));
});

it.effect.each([
  ["ends", Effect.succeed({ exitCode: 0, durationMs: 1 })],
  ["cannot be watched", Effect.die("the terminal is gone")],
] as const)("the progress of a draft ends when its async setup script %s", ([, outcome]) => {
  const scriptEnds = Deferred.makeUnsafe<void>();
  const harness = makeHarness({
    hasCommit: () => Effect.succeed(true),
    runSetup: () =>
      draftSetupStarted(true, Deferred.await(scriptEnds).pipe(Effect.andThen(outcome))),
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    const threadId = ThreadId.make("thread:draft-async-setup");
    yield* launches.prepareDraftWorktree(draftOf(threadId, "/repo/api"));
    assert.equal((yield* tracker.get(threadId))?.phase, "running");
    yield* Deferred.succeed(scriptEnds, undefined);
    const ended = yield* tracker.stream({ threadId }).pipe(
      Stream.filter((setup) => setup?.phase === "done"),
      Stream.runHead,
    );
    assert.isTrue(Option.isSome(ended));
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a draft request leaves the running checkout of an agent alone", () => {
  const harness = makeHarness({ hasCommit: () => Effect.succeed(true) });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    const threadId = ThreadId.make("thread:agent-prepares");
    const agent = yield* Effect.never.pipe(Effect.forkChild({ startImmediately: true }));
    yield* tracker.begin({
      threadId,
      branch: "feature/agent",
      baseRef: "main",
      stages: ["checkout", "agent"],
      fiber: agent,
    });
    const before = yield* tracker.get(threadId);
    const refused = yield* launches
      .prepareDraftWorktree(draftOf(threadId, "/repo/api"))
      .pipe(Effect.flip);
    assert.match(ThreadLaunch.failureDetail(refused), /is a thread already/u);
    assert.deepEqual(yield* tracker.get(threadId), before);
    assert.isTrue(yield* tracker.cancel(threadId));
    assert.isTrue(Exit.isFailure(yield* Fiber.await(agent)));
    assert.isEmpty(harness.createWorktree.mock.calls);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a draft request for a finished thread changes no progress", () => {
  const harness = makeHarness({ hasCommit: () => Effect.succeed(true) });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const threadId = ThreadId.make("thread:draft-became-thread");
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create:draft-became-thread"),
      threadId,
      projectId,
      title: "Thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* launches.prepareDraftWorktree(draftOf(threadId, "/repo/api")).pipe(Effect.flip);
    assert.isNull(yield* tracker.get(threadId));
  }).pipe(Effect.provide(harness.layer));
});

it.effect("the checkout of an agent ends a draft preparation that still checks", () => {
  const check = Deferred.makeUnsafe<void>();
  let checks = 0;
  const harness = makeHarness({
    // Only the check of the draft hangs.
    hasCommit: () =>
      Effect.suspend(() => (++checks === 1 ? Deferred.await(check) : Effect.void)).pipe(
        Effect.as(true),
      ),
  });
  // The checkout of the agent runs until it is cancelled.
  harness.createWorktree.mockImplementation(() => Effect.never);
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threadId = ThreadId.make("thread:draft-then-agent");
    const draft = yield* launches
      .prepareDraftWorktree({ projectId, threadId, baseRef: "main", startFromOrigin: false })
      .pipe(Effect.forkChild);
    const tracker = yield* started(threadId);
    yield* launches.launch({
      commandId: CommandId.make("launch:draft-then-agent"),
      threadId,
      projectId,
      title: "Agent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
      workspaceStrategy: { type: "worktree", baseRef: "main", branch: "feature/agent" },
      initialMessage: {
        messageId: MessageId.make("message:draft-then-agent"),
        text: "Start",
        attachments: [],
      },
    });
    const agent = yield* tracker.stream({ threadId }).pipe(
      Stream.filter(
        (setup) =>
          setup?.stages.some(({ status, id }) => id === "checkout" && status === "running") ===
            true && setup.branch === "feature/agent",
      ),
      Stream.runHead,
    );
    assert.isTrue(Option.isSome(agent));
    yield* Deferred.succeed(check, undefined);
    const ended = yield* Fiber.await(draft);
    assert.isTrue(Exit.isFailure(ended) && Cause.hasInterruptsOnly(ended.cause));
    assert.equal(harness.createWorktree.mock.calls.length, 1);
    assert.equal((yield* tracker.get(threadId))?.branch, "feature/agent");
    assert.isTrue(yield* tracker.cancel(threadId));
  }).pipe(Effect.provide(harness.layer));
});

it.effect("an old async setup script changes nothing in a newer setup", () => {
  const scriptEnds = Deferred.makeUnsafe<void>();
  let printLine: (line: string) => Effect.Effect<void> = () => Effect.void;
  const harness = makeHarness({
    hasCommit: () => Effect.succeed(true),
    runSetup: (input) => {
      printLine = input.observeCompletion!.onOutputLine!;
      return draftSetupStarted(
        true,
        Deferred.await(scriptEnds).pipe(Effect.as({ exitCode: 1, durationMs: 1 })),
      );
    },
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    const threadId = ThreadId.make("thread:draft-old-script");
    yield* launches.prepareDraftWorktree(draftOf(threadId, "/repo/api"));
    const newer = { threadId, branch: null, baseRef: "main", fiber: null };
    yield* tracker.begin({ ...newer, stages: ["checkout", "setup-script"] });
    const before = yield* tracker.get(threadId);
    yield* printLine("old output");
    yield* Deferred.succeed(scriptEnds, undefined);
    // Past every step of the observer of the old script.
    yield* TestClock.adjust("1 second");
    assert.deepEqual(yield* tracker.get(threadId), before);
  }).pipe(Effect.provide(harness.layer));
});
