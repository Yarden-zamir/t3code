import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  EventId,
  NodeId,
  linkOriginIsFenced,
  MessageId,
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadHandoffInput,
  type OrchestrationV2DelegatedFrom,
  type OrchestrationV2LinkOrigin,
  OrchestrationV2TurnItem,
  type OrchestrationV2ThreadProjection,
  type Project,
  type TaskFolder,
  ProjectId,
  ProviderInstanceId,
  type ThreadHandoffError,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Context from "effect/Context";
import * as Queue from "effect/Queue";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";

import { ATTACHMENT_UPLOAD_ROUTE_PREFIX } from "../../assets/AttachmentUpload.ts";
import * as AssetSigner from "../../assets/AssetSigner.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerHttp from "../../http.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { AttachmentToolkit } from "../../mcp/toolkits/attachment/tools.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadImportService from "../../orchestration-v2/ThreadImportService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../../testkit/CapturingCodexAdapter.ts";
import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as PeerForwarding from "../PeerForwarding.ts";
import * as PeerLinks from "../PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "../PeerLinks.testkit.ts";
import * as PeerMcpClient from "../PeerMcpClient.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as ForkAutoMove from "./forkAutoMove.ts";
import * as HandoffImport from "./HandoffImport.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";

// A thread on the laptop moves to the box: both are real orchestrators, the
// box behind its real /mcp, OAuth and upload route, the laptop linked to it,
// and both with a real clone of the same repository. The thread arrives with
// its conversation and its git work, and only one copy stays live.

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

const git = (cwd: string, args: ReadonlyArray<string>) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((processes) =>
      processes.run({
        operation: "ThreadHandoff.test",
        command: "git",
        cwd,
        args,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      }),
    ),
    Effect.map((result) => result.stdout),
    Effect.orDie,
  );

/** An origin and the laptop's and the box's clones of it. */
const makeRepos = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-thread-handoff-" });
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  yield* fileSystem.makeDirectory(seed);
  yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  yield* git(seed, ["init", "--quiet", "--initial-branch=main"]);
  yield* fileSystem.writeFileString(path.join(seed, "app.ts"), "export const version = 1;\n");
  yield* git(seed, ["add", "."]);
  yield* git(seed, ["commit", "--quiet", "-m", "start"]);
  yield* git(seed, ["remote", "add", "origin", origin]);
  yield* git(seed, ["push", "--quiet", "origin", "main"]);
  const laptopRepo = path.join(root, "laptop");
  const boxRepo = path.join(root, "box");
  yield* git(root, ["clone", "--quiet", origin, laptopRepo]);
  yield* git(root, ["clone", "--quiet", origin, boxRepo]);
  // A local remote names no repository to match on, so each clone knows the origin by a
  // forge address that git rewrites to the local one.
  const forgeUrl = "https://github.com/acme/handoff-app.git";
  for (const repo of [laptopRepo, boxRepo]) {
    yield* git(repo, ["remote", "set-url", "origin", forgeUrl]);
    yield* git(repo, ["config", `url.${origin}.insteadOf`, forgeUrl]);
  }
  return { root, laptopRepo, boxRepo, origin, forgeUrl };
});

const projectAt = (id: string, workspaceRoot: string): Project => ({
  id: ProjectId.make(id),
  title: "app",
  workspaceRoot,
  // Blank, as a cold enrichment cache leaves it: both sides resolve the
  // clones' shared origin themselves.
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  deletedAt: null,
});

/** Seeds `projects` into the environment's real ProjectStore so ProjectService resolves them. */
const seedProjects = (projects: ReadonlyArray<Project>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ProjectStore.ProjectStoreV2;
      yield* Effect.forEach(projects, (project, index) =>
        store.apply({
          sequence: index + 1,
          eventId: EventId.make(`seed-project:${project.id}`),
          aggregateKind: "project",
          aggregateId: project.id,
          occurredAt: project.createdAt,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId: project.id,
            title: project.title,
            workspaceRoot: project.workspaceRoot,
            defaultModelSelection: project.defaultModelSelection,
            scripts: project.scripts,
            ...(project.trackedFolders === undefined
              ? {}
              : { trackedFolders: project.trackedFolders }),
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          },
        }),
      );
    }),
  ).pipe(Layer.provide(ProjectStore.layer));

/** What each test runs on: a test HTTP server, git, and Node. */
const layerTestHost = Layer.mergeAll(NodeHttpServer.layerTest, VcsProcess.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** A real orchestrator on an in-memory database, with a capturing provider. */
const layerOrchestration = (
  name: string,
  workspace: string,
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  holdTurn?: Effect.Effect<void>,
) => {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provideMerge(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provideMerge(layerDatabase)),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    {
      name,
      runtimePolicyOverride: {
        cwd: workspace,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
      },
    },
    ProviderAdapterRegistry.layerSingle(
      makeCapturingCodexAdapter(captured, {
        response: `${name} replied.`,
        modelSelection,
        ...(holdTurn === undefined ? {} : { holdTurn }),
      }),
    ),
    { databaseLayer: layerDatabase },
  );
  return ThreadManagement.layer.pipe(
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
    Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
    Layer.provideMerge(layerStores),
  );
};

/** The box: its real tools on a real /mcp, with uploads, on its own repo. */
const serveBox = (
  boxRepo: string,
  stateDir: string,
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  projects: ReadonlyArray<Project> = [projectAt("project:box", boxRepo)],
  descriptor = box,
) =>
  Effect.gen(function* () {
    const core = yield* Layer.mergeAll(
      ThreadImportService.layer.pipe(
        Layer.provideMerge(layerOrchestration("box", boxRepo, captured)),
      ),
      VcsProcess.layer,
    ).pipe(
      Layer.provide(NodeCrypto.layer),
      // Not merged out: uploads are signed, stored and read with the served peer's own.
      Layer.provide(
        ServerSecretStore.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), stateDir)),
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
      Layer.build,
    );
    const layerCore = Layer.succeedContext(core);
    // One signer for the tool that signs an upload URL and the route that checks it.
    const layerUploads = Layer.succeedContext(
      yield* Layer.mergeAll(AssetSigner.layer, DocumentText.layer).pipe(
        Layer.provide(
          ServerSecretStore.layer.pipe(
            Layer.provideMerge(ServerConfig.layerTest(process.cwd(), stateDir)),
          ),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.build,
      ),
    );
    const layerBoxEnv = Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(descriptor.environmentId),
      getDescriptor: Effect.succeed(descriptor),
    });
    const layerBoxPeerLinks = PeerMcpClient.layer.pipe(
      Layer.provideMerge(PeerLinks.layer),
      Layer.provide(FetchHttpClient.layer),
    );
    const layerBoxSupport = McpToolkitSupport.layerMcpToolkitSupport.pipe(
      Layer.provideMerge(seedProjects(projects)),
      Layer.provide(ServerConfig.layerTest(process.cwd(), stateDir)),
      Layer.provide(layerBoxPeerLinks),
      Layer.provide(layerBoxEnv),
      Layer.provide(FetchHttpClient.layer),
    );
    const tools = Layer.mergeAll(
      McpHttpServer.layerOrchestratorToolkit,
      McpHttpServer.layerProjectRegistration,
      McpHttpServer.layerAttachmentToolkit,
    ).pipe(
      Layer.provide(HandoffImport.layer.pipe(Layer.provide(HandoffGit.layer))),
      Layer.provide(layerBoxSupport),
      Layer.provide(layerCore),
      Layer.provide(layerUploads),
      Layer.provide(NodeCrypto.layer),
    );
    const served = yield* servePeer(descriptor, tools, ServerHttp.layerAttachmentUploadRoute).pipe(
      Effect.provide(Layer.merge(layerCore, layerUploads)),
    );
    return {
      ...served,
      orchestrator: Context.get(core, Orchestrator.OrchestratorV2),
    };
  });

/** The laptop: a real orchestrator with a thread mid-conversation, linked to the box. */
const makeLaptop = (
  laptopRepo: string,
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  holdTurn?: Effect.Effect<void>,
  lostImportReplies?: Ref.Ref<number>,
  pauseFirstPack?: Effect.Effect<void>,
  laptopProjects: ReadonlyArray<Project> = [projectAt("project:laptop", laptopRepo)],
  taskFolder?: TaskFolder,
  // Runs after each settle reads a thread's turns, before it acts on them.
  afterSettleReadsTurns?: Effect.Effect<void>,
  fork: {
    /** The box answers as a T3 that does not know these t3_thread_import arguments. */
    readonly olderPeerRefuses?: ReadonlyArray<string>;
    /** Runs once t3_attachment_prepare_upload answers, before the bytes are sent. */
    readonly afterPrepareUpload?: Effect.Effect<void>;
    /** This many imports fail as if the box did not answer, without reaching it. */
    readonly unreachableImports?: Ref.Ref<number>;
    /** Runs after the move reads a thread's shell, once the shell is read. */
    readonly afterShellRead?: (threadId: ThreadId) => Effect.Effect<void>;
    /** While true for a thread, the move cannot read its shell. */
    readonly shellUnreadable?: (threadId: ThreadId) => boolean;
    /** Runs when an import fails as unanswered (`unreachableImports`). */
    readonly onUnreachableImport?: Effect.Effect<void>;
    /** Names every tool the move calls there, in order. */
    readonly toolCalls?: Ref.Ref<ReadonlyArray<string>>;
    /** Runs as the move calls each tool there, by name. */
    readonly onToolCall?: (name: string) => Effect.Effect<void>;
    /** While true, reading a thread there gets no answer. */
    readonly readFails?: () => boolean;
    /** Calls of the tools this refuses get no answer. */
    readonly toolFails?: (name: string) => boolean;
    /** Runs after the move's command with this id prefix is accepted. */
    readonly afterCommand?: (commandId: string) => Effect.Effect<void>;
    /** The move's commands this refuses fail before they reach the orchestrator. */
    readonly refuseCommand?: (commandId: string) => boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const linking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
    const path = yield* Path.Path;
    const core = yield* layerOrchestration("laptop", laptopRepo, captured, holdTurn).pipe(
      Layer.provideMerge(
        ServerSecretStore.layer.pipe(
          Layer.provideMerge(
            ServerConfig.layerTest(
              process.cwd(),
              path.join(path.dirname(laptopRepo), "laptop-state"),
            ),
          ),
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
      Layer.build,
    );
    const olderPeerRefuses = fork.olderPeerRefuses ?? [];
    const forwarding =
      lostImportReplies === undefined &&
      olderPeerRefuses.length === 0 &&
      fork.afterPrepareUpload === undefined &&
      fork.unreachableImports === undefined &&
      fork.toolCalls === undefined &&
      fork.onToolCall === undefined &&
      fork.readFails === undefined &&
      fork.toolFails === undefined
        ? PeerForwarding.layer
        : Layer.effect(
            PeerForwarding.PeerForwarding,
            Effect.gen(function* () {
              const peer = yield* PeerForwarding.PeerForwarding;
              return PeerForwarding.PeerForwarding.of({
                ...peer,
                readThread: (scope, environmentId, input) =>
                  fork.readFails?.() === true
                    ? Effect.fail(
                        new OrchestratorMcpFailure({
                          code: "orchestration_error",
                          message: "The linked environment stopped answering.",
                        }),
                      )
                    : peer.readThread(scope, environmentId, input),
                call: (scope, tool, environmentId, input, options) => {
                  const unreachable =
                    tool.name === "t3_thread_import" && fork.unreachableImports !== undefined
                      ? Ref.modify(fork.unreachableImports, (count) => [
                          count > 0,
                          Math.max(0, count - 1),
                        ])
                      : Effect.succeed(false);
                  const unknown =
                    tool.name === "t3_thread_import"
                      ? olderPeerRefuses.filter((name) => Object.hasOwn(input as object, name))
                      : [];
                  const record = Effect.andThen(
                    fork.toolCalls === undefined
                      ? Effect.void
                      : Ref.update(fork.toolCalls, (calls) => [...calls, tool.name]),
                    fork.onToolCall?.(tool.name) ?? Effect.void,
                  );
                  return Effect.flatMap(Effect.andThen(record, unreachable), (fails) =>
                    fails || fork.toolFails?.(tool.name) === true
                      ? (fork.onUnreachableImport ?? Effect.void).pipe(
                          Effect.andThen(
                            Effect.fail(
                              new OrchestratorMcpFailure({
                                code: "orchestration_error",
                                message: "The linked environment stopped answering.",
                              }),
                            ),
                          ),
                        )
                      : unknown.length > 0
                        ? Effect.fail(
                            new OrchestratorMcpFailure({
                              code: "invalid_request",
                              message: `Invalid parameters for tool 't3_thread_import': Unknown argument${unknown.length > 1 ? "s" : ""} ${unknown.map((name) => `"${name}"`).join(", ")}. Accepted arguments: source, title, messages.`,
                            }),
                          )
                        : peer.call(scope, tool, environmentId, input, options).pipe(
                            Effect.tap(() =>
                              tool.name === "t3_thread_import" && lostImportReplies !== undefined
                                ? Ref.getAndUpdate(lostImportReplies, (count) =>
                                    Math.max(0, count - 1),
                                  ).pipe(
                                    Effect.flatMap((count) =>
                                      count > 0
                                        ? Effect.fail(
                                            new OrchestratorMcpFailure({
                                              code: "orchestration_error",
                                              message: "The linked environment stopped answering.",
                                            }),
                                          )
                                        : Effect.void,
                                    ),
                                  )
                                : Effect.void,
                            ),
                            Effect.tap(() =>
                              tool.name === "t3_attachment_prepare_upload"
                                ? (fork.afterPrepareUpload ?? Effect.void)
                                : Effect.void,
                            ),
                          ),
                  );
                },
              });
            }),
          ).pipe(Layer.provide(PeerForwarding.layer));
    const handoffGit =
      pauseFirstPack === undefined
        ? HandoffGit.layer
        : Layer.effect(
            HandoffGit.HandoffGit,
            Effect.gen(function* () {
              const git = yield* HandoffGit.HandoffGit;
              const first = yield* Ref.make(true);
              return HandoffGit.HandoffGit.of({
                ...git,
                pack: (input) =>
                  Ref.getAndSet(first, false).pipe(
                    Effect.flatMap((pause) => (pause ? pauseFirstPack : Effect.void)),
                    Effect.andThen(git.pack(input)),
                  ),
              });
            }),
          ).pipe(Layer.provide(HandoffGit.layer));
    const afterShellRead = fork.afterShellRead;
    const shellUnreadable = fork.shellUnreadable;
    const afterCommand = fork.afterCommand;
    const threadsHere =
      afterSettleReadsTurns === undefined &&
      afterShellRead === undefined &&
      shellUnreadable === undefined &&
      afterCommand === undefined &&
      fork.refuseCommand === undefined
        ? Layer.empty
        : Layer.effect(
            ThreadManagement.ThreadManagementService,
            Effect.gen(function* () {
              const threads = yield* ThreadManagement.ThreadManagementService;
              return ThreadManagement.ThreadManagementService.of({
                ...threads,
                getThreadRecords: (id, kinds, options) => {
                  const read: ReadonlyArray<string> = kinds;
                  return threads
                    .getThreadRecords(id, kinds, options)
                    .pipe(
                      Effect.tap(() =>
                        read.includes("runs") && read.includes("messages")
                          ? (afterSettleReadsTurns ?? Effect.void)
                          : Effect.void,
                      ),
                    );
                },
                dispatch: (command) =>
                  fork.refuseCommand?.(command.commandId) === true
                    ? Effect.fail(
                        new Orchestrator.OrchestratorDispatchError({
                          commandId: command.commandId,
                          commandType: command.type,
                          cause: "Refused by the test.",
                        }),
                      )
                    : threads
                        .dispatch(command)
                        .pipe(Effect.tap(() => afterCommand?.(command.commandId) ?? Effect.void)),
                getThreadShell: (id) =>
                  shellUnreadable?.(id) === true
                    ? Effect.fail(new Orchestrator.OrchestratorProjectionError({ threadId: id }))
                    : threads
                        .getThreadShell(id)
                        .pipe(Effect.tap(() => afterShellRead?.(id) ?? Effect.void)),
              });
            }),
          ).pipe(Layer.provide(Layer.succeedContext(core)));
    const layerTaskFolders =
      taskFolder === undefined
        ? Layer.empty
        : Layer.effect(
            TaskFolders.TaskFolders,
            Effect.map(TaskFolders.TaskFolders, (real) =>
              TaskFolders.TaskFolders.of({
                ...real,
                find: (target) =>
                  Effect.succeed(target.startsWith(taskFolder.root) ? taskFolder : null),
              }),
            ),
          );
    const layerHere = ThreadHandoff.layer.pipe(
      Layer.provideMerge(forwarding),
      Layer.provide(handoffGit),
      Layer.provide(layerTaskFolders),
      Layer.provide(McpToolkitSupport.layerMcpToolkitSupport),
      Layer.provide(seedProjects(laptopProjects)),
      Layer.provide(
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(laptop.environmentId),
          getDescriptor: Effect.succeed(laptop),
        }),
      ),
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provide(threadsHere),
      Layer.provide(Layer.succeedContext(core)),
      Layer.provide(VcsProcess.layer),
      Layer.provide(NodeCrypto.layer),
      // Uploads go to the box's own address, not the test server's.
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge(NodeServices.layer),
      Layer.fresh,
    );
    const here = yield* Layer.build(layerHere);
    return {
      links: Context.get(linking, PeerLinks.PeerLinks),
      sink: Context.get(core, EventSink.EventSinkV2),
      orchestrator: Context.get(core, Orchestrator.OrchestratorV2),
      threads: Context.get(core, ThreadManagement.ThreadManagementService),
      handoff: Context.get(here, ThreadHandoff.ThreadHandoff),
      // Fork: a new ThreadHandoff over the same records, as after a restart.
      restart: Layer.build(layerHere).pipe(
        Effect.map((rebuilt) => Context.get(rebuilt, ThreadHandoff.ThreadHandoff)),
      ),
      // Fork: what an MCP call here runs with, for the auto-move tests. Settings are the
      // linking environment's, which ThreadHandoff reads too.
      context: Context.merge(Context.merge(core, here), linking),
    };
  });

const threadId = ThreadId.make("thread:laptop-login");

/** The laptop's thread: one finished turn about the bug, on the laptop's checkout. */
const createThread = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  laptopRepo: string,
  id = threadId,
) =>
  laptopEnv.orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`command:create:${id}`),
    threadId: id,
    projectId: ProjectId.make("project:laptop"),
    title: "Flaky login test",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: laptopRepo,
  });

const seedThread = (laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>, laptopRepo: string) =>
  Effect.gen(function* () {
    yield* createThread(laptopEnv, laptopRepo);
    yield* laptopEnv.orchestrator.dispatch({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:send:laptop-login"),
      threadId,
      messageId: MessageId.make("message:laptop-login:1"),
      text: "LAPTOP_QUESTION: why does the login test flake?",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
    });
    yield* idle(laptopEnv.orchestrator, threadId);
  });

/** The thread's projection once `done` holds, read after each of its events. */
const until = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  id: ThreadId,
  done: (projection: OrchestrationV2ThreadProjection) => boolean,
) =>
  orchestrator.streamStoredEvents.pipe(
    Stream.filter((stored) => stored.event.threadId === id),
    Stream.mapEffect(() => orchestrator.getThreadProjection(id)),
    Stream.filter(done),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.orDie,
  );

const idle = (orchestrator: Orchestrator.OrchestratorV2["Service"], id: ThreadId) =>
  until(
    orchestrator,
    id,
    (projection) =>
      projection.runs.length > 0 &&
      projection.runs.every(
        (run) => !["queued", "starting", "running", "waiting", "preparing"].includes(run.status),
      ),
  );

it.live("finishes the original thread move after disconnecting during packaging", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const packaging = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const a = yield* makeLaptop(
        laptopRepo,
        turns,
        undefined,
        undefined,
        Deferred.succeed(packaging, undefined).pipe(Effect.andThen(Deferred.await(resume))),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);

      const request = yield* a.handoff
        .start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(packaging);
      const source = yield* a.orchestrator.getThreadProjection(threadId);
      // A WebSocket disconnect interrupts its outstanding request.
      const disconnect = yield* Fiber.interrupt(request).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(disconnect);

      const after = yield* until(
        a.orchestrator,
        threadId,
        ({ thread }) => thread.handoff?.state === "departed",
      );
      expect(after.thread.handoff?.handoffId).toBe(source.thread.handoff?.handoffId);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live.each([
  { lost: 0, checkoutRemoved: false },
  { lost: 2, checkoutRemoved: false },
  { lost: 2, checkoutRemoved: true },
])(
  "a thread moves with its conversation and work after $lost lost import replies (checkout removed: $checkoutRemoved)",
  ({ lost, checkoutRemoved }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const boxTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const laptopTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), boxTurns);
        const dropped = yield* Ref.make(lost);
        const a = yield* makeLaptop(laptopRepo, laptopTurns, undefined, dropped);
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, laptopRepo);

        // The thread's work on the laptop: an unpushed commit, then uncommitted edits.
        yield* git(laptopRepo, ["checkout", "--quiet", "-b", "fix/login"]);
        yield* fileSystem.writeFileString(
          path.join(laptopRepo, "app.ts"),
          "export const version = 2;\n",
        );
        yield* git(laptopRepo, ["commit", "--quiet", "-am", "unpushed fix"]);
        yield* fileSystem.writeFileString(
          path.join(laptopRepo, "app.ts"),
          "export const version = 3;\n",
        );
        yield* fileSystem.writeFileString(path.join(laptopRepo, "notes.md"), "# findings\n");

        expect((yield* a.handoff.options(threadId)).options).toEqual([
          {
            environmentId: box.environmentId,
            label: "Box",
            projectId: "project:box",
            reason: null,
          },
        ]);
        const start = a.handoff.start({ threadId, environmentId: box.environmentId });
        if (lost > 0) {
          yield* Effect.flip(start);
          const before = yield* a.orchestrator.getThreadProjection(threadId);
          expect(before.thread.handoff?.state).toBe("departing");
          if (checkoutRemoved) {
            expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(1);
            yield* fileSystem.remove(laptopRepo, { recursive: true });
          }
          yield* a.handoff.settle(threadId);
        } else {
          yield* start;
        }
        const source = yield* a.orchestrator.getThreadProjection(threadId);
        const moved = source.thread.handoff;
        expect(moved?.state).toBe("departed");
        if (moved?.state !== "departed") return;

        // On the box: the thread, its history, its first run with that context.
        const there = yield* idle(b.orchestrator, moved.threadId);
        expect(there.thread.historyOrigin).toBe("v1_import");
        expect(there.messages.some((message) => message.text.includes("LAPTOP_QUESTION"))).toBe(
          true,
        );
        const [firstTurn] = yield* Ref.get(boxTurns);
        expect(firstTurn?.text).toContain("LAPTOP_QUESTION");
        expect(firstTurn?.text).toContain("Continue where it left off.");
        // ...in a new worktree on the branch, with the commit and the edits.
        const worktree = there.thread.worktreePath!;
        expect(there.thread.branch).toBe("fix/login");
        expect((yield* git(worktree, ["log", "-1", "--format=%s"])).trim()).toBe("unpushed fix");
        expect(yield* fileSystem.readFileString(path.join(worktree, "app.ts"))).toBe(
          "export const version = 3;\n",
        );
        expect(yield* fileSystem.readFileString(path.join(worktree, "notes.md"))).toBe(
          "# findings\n",
        );

        // On the laptop: read-only, pointing at the box.
        const here = yield* a.orchestrator.getThreadProjection(threadId);
        expect(here.thread.handoff).toMatchObject({ state: "departed", threadId: moved.threadId });
        const refused = yield* a.orchestrator
          .dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:send:after-move"),
            threadId,
            messageId: MessageId.make("message:after-move"),
            text: "Still here?",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          })
          .pipe(Effect.flip);
        expect(refused.message).toBe("This thread moved to Box. Continue it there.");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("a thread whose subagents were stopped moves with their task and their work", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const releases = yield* Queue.unbounded<void>();
      const a = yield* makeLaptop(laptopRepo, turns, Queue.take(releases));
      yield* linkTo(a.links, b, "full-access");
      const seeding = yield* seedThread(a, laptopRepo).pipe(Effect.forkScoped);
      const asked = (yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.some((run) => run.status === "running"),
      )).runs.at(-1)!;
      yield* a.orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("command:delegate:laptop-login"),
        parentThreadId: threadId,
        parentRunId: asked.id,
        parentNodeId: asked.rootNodeId!,
        task: "SUBAGENT_TASK: bisect the flake",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      // The thread's own turn ends; its subagent is still at work.
      yield* Queue.offer(releases, undefined);
      yield* Fiber.join(seeding);
      const refused = yield* a.handoff
        .start({ threadId, environmentId: box.environmentId })
        .pipe(Effect.flip);
      expect(refused.message).toContain("subagents are still working");

      // Dispose before stopping so the completion cannot wake the parent during the move.
      const [task] = (yield* a.orchestrator.getThreadProjection(threadId)).subagents;
      yield* a.orchestrator.dispatch({
        type: "delegated_task.completion-delivery.dispose",
        commandId: CommandId.make("command:delegate:laptop-login:dispose"),
        parentThreadId: threadId,
        taskId: task!.id,
      });
      yield* a.threads.stopDelegatedTasks({
        threadId,
        commandId: CommandId.make("command:delegate:laptop-login:stop"),
      });
      // The subagent worked in a checkout of its own, and left a file there.
      const child = task!.childThreadId!;
      const own = path.join(root, "laptop-subagent");
      yield* git(laptopRepo, ["worktree", "add", "--quiet", "-b", "sub/bisect", own]);
      // Only the subagent branch uses LFS.
      yield* fileSystem.writeFileString(
        path.join(own, "asset.bin"),
        `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 123\n`,
      );
      yield* git(own, ["add", "asset.bin"]);
      yield* git(own, ["commit", "--quiet", "-m", "Add LFS asset"]);
      yield* git(own, ["push", "--quiet", "--no-verify", "origin", "HEAD"]);
      yield* fileSystem.writeFileString(path.join(own, "bisect.md"), "# first bad commit\n");
      yield* a.orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("command:delegate:laptop-login:checkout"),
        threadId: child,
        branch: "sub/bisect",
        worktreePath: own,
      });
      const [stopped] = (yield* until(a.orchestrator, threadId, (projection) =>
        ["cancelled", "interrupted"].includes(projection.subagents[0]?.status ?? ""),
      )).subagents;
      // The newest result alone exceeds one report chunk. Older reports exhaust both budgets.
      const newest = "結果".repeat(3900) + " NEWEST_RESULT";
      yield* a.sink.write({
        events: [
          {
            type: "message.updated",
            threadId,
            runId: asked.id,
            id: EventId.make("event:laptop:answer"),
            occurredAt: stopped!.updatedAt,
            payload: {
              id: MessageId.make("message:laptop:answer"),
              threadId,
              runId: asked.id,
              nodeId: asked.rootNodeId,
              role: "assistant",
              text: "LAPTOP_ANSWER: retry race. " + "trace ".repeat(1000),
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "provider",
              createdAt: stopped!.updatedAt,
              updatedAt: stopped!.updatedAt,
            },
          },
          {
            type: "subagent.updated",
            threadId,
            id: EventId.make("event:report:latest"),
            occurredAt: stopped!.updatedAt,
            payload: { ...stopped!, startedAt: stopped!.updatedAt, result: newest },
          },
          ...Array.from({ length: 21 }, (_, index) => ({
            type: "subagent.updated" as const,
            threadId,
            id: EventId.make(`event:report:${index}`),
            occurredAt: stopped!.updatedAt,
            payload: {
              ...stopped!,
              id: NodeId.make(`node:report:${index}`),
              childThreadId: null,
              startedAt: null,
              origin: "provider_native" as const,
              status: "completed" as const,
              prompt: `Check log ${index} for retries`,
              result: `LOG_RESULT ${index} found retries ` + "x".repeat(7900),
            },
          })),
        ],
      });
      yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
      if (moved?.state !== "departed") return yield* Effect.die("the thread did not move");
      const there = yield* idle(b.orchestrator, moved.threadId);
      const reports = there.messages.find((message) =>
        message.text.includes("Task: SUBAGENT_TASK: bisect the flake"),
      );
      expect(reports?.role).toBe("assistant");
      expect(reports?.text).toContain("(interrupted)");
      const branch = `t3code/moved/${moved.handoffId.slice(0, 8)}/1-sub-bisect`;
      expect(there.thread.movedSubagentBranches).toEqual([branch]);
      const first = (yield* Ref.get(turns)).find((turn) => turn.threadId === moved.threadId);
      expect(first?.text).toContain(`${branch} (Git LFS pointers)`);
      expect(first?.text).toContain("LFS endpoint already trusted on this machine");
      expect(first?.text).toContain("LOG_RESULT");
      expect(first?.text).toContain("SUBAGENT_TASK");
      expect(first?.text).toContain("NEWEST_RESULT");
      expect(first?.text).toContain("LAPTOP_QUESTION");
      expect(first?.text).toContain("LAPTOP_ANSWER");
      const summary = there.contextHandoffs[0]?.summaryText;
      expect(summary).toContain("LAPTOP_QUESTION");
      expect(summary).toContain("LAPTOP_ANSWER");
      const history = there.messages.map((message) => message.text).join("\n");
      expect(history).toContain("Check log 0 for retries");
      expect(history).toContain("LOG_RESULT 0 found retries");
      expect(reports?.text).toContain(`here as the branch ${branch}, whose last commit holds`);
      expect((yield* git(boxRepo, ["show", `${branch}:bisect.md`])).trim()).toBe(
        "# first bad commit",
      );
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("moves only this No project folder and resumes once after a lost reply", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-scratch-handoff-" });
      const scratch = path.join(root, "laptop-state", "scratch");
      const folder = path.join(scratch, "login");
      yield* fs.makeDirectory(path.join(folder, "results"), { recursive: true });
      yield* fs.writeFileString(path.join(folder, "results", "notes.md"), "# findings");
      yield* fs.writeFileString(path.join(folder, ".gitignore"), "private.txt");
      yield* fs.writeFileString(path.join(folder, "private.txt"), "private");
      yield* fs.writeFileString(path.join(scratch, "other-thread.txt"), "other");
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const boxState = path.join(root, "box-state");
      const b = yield* serveBox(root, boxState, turns, []);
      const a = yield* makeLaptop(
        path.join(root, "laptop"),
        turns,
        undefined,
        yield* Ref.make(2),
        undefined,
        [projectAt("project:laptop", scratch)],
      );
      yield* seedThread(a, folder);
      // Link and move needs the transfer kind before the first machine is linked.
      expect(yield* a.handoff.options(threadId)).toEqual({ scratch: true, options: [] });
      const checkout = path.join(scratch, "checkout");
      yield* fs.makeDirectory(checkout);
      yield* git(checkout, ["init", "--quiet", "--initial-branch=main"]);
      yield* git(checkout, ["commit", "--quiet", "--allow-empty", "-m", "initial"]);
      const checkoutId = ThreadId.make("thread:checkout");
      yield* createThread(a, checkout, checkoutId);
      expect((yield* a.handoff.options(checkoutId)).scratch).toBe(false);
      yield* linkTo(a.links, b, "auto");
      expect((yield* a.handoff.options(threadId)).options).toEqual([
        { environmentId: box.environmentId, label: "Box", projectId: null, reason: null },
      ]);
      const link = path.join(folder, "hardlink");
      yield* fs.link(path.join(folder, "results", "notes.md"), link);
      const refused = yield* Effect.flip(
        a.handoff.start({ threadId, environmentId: box.environmentId }),
      );
      expect(refused.reason).toBe("refused");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
        "failed",
      );
      yield* fs.remove(link);
      yield* Effect.flip(a.handoff.start({ threadId, environmentId: box.environmentId }));
      yield* fs.remove(folder, { recursive: true });
      yield* a.handoff.settle(threadId);
      const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
      expect(moved?.state).toBe("departed");
      if (moved?.state !== "departed") return;
      const there = yield* idle(b.orchestrator, moved.threadId);
      expect(there.thread.runtimeMode).toBe("auto");
      expect(there.messages.some((message) => message.text.includes("LAPTOP_QUESTION"))).toBe(true);
      const cwd = there.thread.worktreePath!;
      const destination = path.join(boxState, "scratch");
      expect(path.dirname(cwd)).toBe(destination);
      expect(yield* fs.readDirectory(destination)).toEqual([path.basename(cwd)]);
      expect(yield* fs.readFileString(path.join(cwd, "results", "notes.md"))).toBe("# findings");
      expect(yield* fs.exists(path.join(cwd, "private.txt"))).toBe(false);
      expect(yield* fs.exists(path.join(cwd, "other-thread.txt"))).toBe(false);
      expect(there.runs).toHaveLength(1);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a thread outside git does not arrive without its files", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-thread-handoff-" });
      const laptopFolder = path.join(root, "laptop-scratch");
      const boxFolder = path.join(root, "box-scratch");
      yield* fileSystem.makeDirectory(laptopFolder);
      yield* fileSystem.makeDirectory(boxFolder);
      yield* fileSystem.writeFileString(path.join(laptopFolder, "notes.md"), "# findings\n");
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxFolder, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopFolder, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopFolder);

      // The picker offers no destination it would refuse once accepted.
      expect((yield* a.handoff.options(threadId)).options).toEqual([
        {
          environmentId: box.environmentId,
          label: "Box",
          projectId: null,
          reason: "This thread's folder is not a Git repository with a commit, so it cannot move.",
        },
      ]);
      const started = yield* Effect.result(
        a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
        }),
      );
      const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
      // Either the move is refused, or the thread arrives with the folder's files.
      if (moved?.state !== "departed") {
        expect(started._tag).toBe("Failure");
        return;
      }
      const there = yield* idle(b.orchestrator, moved.threadId);
      const cwd = there.thread.worktreePath ?? boxFolder;
      expect(yield* fileSystem.exists(path.join(cwd, "notes.md"))).toBe(true);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

/** A second repository each side's project tracks beside its root, cloned from one origin. */
const makeLib = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const libOrigin = path.join(root, "lib-origin.git");
    const libSeed = path.join(root, "lib-seed");
    const laptopLib = path.join(root, "laptop-lib");
    const boxLib = path.join(root, "box-lib");
    yield* fileSystem.makeDirectory(libSeed);
    yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", libOrigin]);
    yield* git(libSeed, ["init", "--quiet", "--initial-branch=main"]);
    yield* fileSystem.writeFileString(path.join(libSeed, "lib.ts"), "export const lib = 1;\n");
    yield* git(libSeed, ["add", "."]);
    yield* git(libSeed, ["commit", "--quiet", "-m", "start"]);
    yield* git(libSeed, ["push", "--quiet", libOrigin, "main"]);
    yield* git(root, ["clone", "--quiet", libOrigin, laptopLib]);
    yield* git(root, ["clone", "--quiet", libOrigin, boxLib]);
    return { laptopLib, boxLib };
  });

const trackLib = (project: Project, lib: string): Project => ({
  ...project,
  trackedFolders: [{ path: lib, name: "lib" }],
});

it.live("a thread does not arrive without the edits in its project's tracked repositories", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const { laptopLib, boxLib } = yield* makeLib(root);

      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns, [
        trackLib(projectAt("project:box", boxRepo), boxLib),
      ]);
      const a = yield* makeLaptop(laptopRepo, turns, undefined, undefined, undefined, [
        trackLib(projectAt("project:laptop", laptopRepo), laptopLib),
      ]);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      yield* fileSystem.writeFileString(
        path.join(laptopLib, "lib.ts"),
        "export const lib = 'SIBLING_EDIT';\n",
      );

      const started = yield* Effect.result(
        a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
        }),
      );
      const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
      // Either the move is refused, or the sibling's edit reaches a checkout on the box.
      if (moved?.state !== "departed") {
        expect(started._tag).toBe("Failure");
        return;
      }
      const boxFiles = yield* fileSystem.readDirectory(root, { recursive: true });
      const carried = yield* Effect.forEach(
        boxFiles.filter(
          (file) => file.endsWith("lib.ts") && !file.startsWith("laptop") && !file.includes(".git"),
        ),
        (file) => fileSystem.readFileString(path.join(root, file)),
      );
      expect(carried.some((text) => text.includes("SIBLING_EDIT"))).toBe(true);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a worktree thread is held to its own task folder's repositories", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const { laptopLib, boxLib } = yield* makeLib(root);
      // The thread's task folder: a worktree of the project folder and one of the tracked lib.
      const taskRoot = path.join(root, "task");
      const taskApp = path.join(taskRoot, "app");
      const taskLib = path.join(taskRoot, "lib");
      yield* git(laptopRepo, ["worktree", "add", "--quiet", "-b", "t3/task", taskApp]);
      yield* git(laptopLib, ["worktree", "add", "--quiet", "-b", "t3/task", taskLib]);
      const taskFolder: TaskFolder = {
        root: taskRoot,
        projectId: ProjectId.make("project:laptop"),
        projectRoot: laptopRepo,
        anchor: root,
        projectPath: taskApp,
        projectIsWorktree: true,
        repositories: [{ repositoryPath: laptopLib, worktreePath: taskLib, name: "lib" }],
      };

      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns, [
        trackLib(projectAt("project:box", boxRepo), boxLib),
      ]);
      const a = yield* makeLaptop(
        laptopRepo,
        turns,
        undefined,
        undefined,
        undefined,
        [trackLib(projectAt("project:laptop", laptopRepo), laptopLib)],
        taskFolder,
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, taskApp);
      // Someone else's work in the lib's own checkout is not this thread's to carry.
      yield* fileSystem.writeFileString(path.join(laptopLib, "notes.md"), "unrelated\n");
      yield* fileSystem.writeFileString(
        path.join(taskLib, "lib.ts"),
        "export const lib = 'SIBLING_EDIT';\n",
      );
      const move = a.handoff.start({
        threadId,
        environmentId: box.environmentId,
        projectId: ProjectId.make("project:box"),
      });

      const refused = yield* Effect.flip(move);
      expect(refused.message).toContain("Tracked repository lib has uncommitted changes");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).not.toBe(
        "departed",
      );

      // A stash is saved work, not a change left in the working tree.
      yield* git(taskLib, ["config", "status.showStash", "true"]);
      yield* git(taskLib, ["stash", "push", "--quiet"]);
      yield* move;
      const departed = yield* until(
        a.orchestrator,
        threadId,
        (projection) => projection.thread.handoff?.state === "departed",
      );
      expect(departed.thread.handoff?.state).toBe("departed");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a thread moved over a limited link stays fenced until its user there adopts it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "auto");
      yield* seedThread(a, laptopRepo);
      yield* git(laptopRepo, ["checkout", "--quiet", "-b", "fix/login"]);

      const moved = yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      if (moved.state !== "departed") return yield* Effect.die("not departed");
      const origin = b.orchestrator
        .getThreadProjection(moved.threadId)
        .pipe(Effect.map((projection) => projection.thread.linkOrigin));
      // The box cannot tell that a person accepted the move, so the link's fence holds.
      const arrived = yield* origin;
      // The thread ran in full access on the laptop; here it gets the most its link allows.
      expect((yield* b.orchestrator.getThreadProjection(moved.threadId)).thread.runtimeMode).toBe(
        "auto",
      );
      expect(arrived?.access).toBe("auto");
      expect(arrived !== undefined && linkOriginIsFenced(arrived)).toBe(true);

      const adopt = b.orchestrator.dispatch({
        type: "thread.link-origin.adopt",
        commandId: CommandId.make("command:adopt"),
        threadId: moved.threadId,
      });
      yield* adopt;
      const adopted = yield* origin;
      expect(adopted).toMatchObject({ access: "auto", adopted: true });
      expect(adopted !== undefined && linkOriginIsFenced(adopted)).toBe(false);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a thread still held to a limited link cannot be moved on until it is adopted", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      // The link onward is broader than the one this thread came in over.
      yield* linkTo(a.links, b, "full-access");
      yield* a.orchestrator.dispatch({
        type: "thread.create",
        createdBy: "agent",
        creationSource: "mcp",
        commandId: CommandId.make("command:create:fenced"),
        threadId,
        projectId: ProjectId.make("project:laptop"),
        title: "Came over a limited link",
        modelSelection,
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: laptopRepo,
        linkOrigin: { sessionId: "session-elsewhere", label: "Elsewhere", access: "auto" },
      });

      const refused = yield* a.handoff
        .start({ threadId, environmentId: box.environmentId })
        .pipe(Effect.flip);
      expect(refused.message).toContain("limited link");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toBeUndefined();

      yield* a.orchestrator.dispatch({
        type: "thread.link-origin.adopt",
        commandId: CommandId.make("command:adopt:fenced"),
        threadId,
      });
      const moved = yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      expect(moved.state).toBe("departed");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a move refused because the branch diverged releases the source thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      // The box has its own commit on the branch the laptop's thread is on.
      yield* git(laptopRepo, ["checkout", "--quiet", "-b", "fix/login"]);
      yield* fileSystem.writeFileString(
        path.join(laptopRepo, "app.ts"),
        "export const version = 2;\n",
      );
      yield* git(laptopRepo, ["commit", "--quiet", "-am", "laptop fix"]);
      yield* git(boxRepo, ["checkout", "--quiet", "-b", "fix/login"]);
      yield* fileSystem.writeFileString(path.join(boxRepo, "box.ts"), "export const b = 1;\n");
      yield* git(boxRepo, ["add", "."]);
      yield* git(boxRepo, ["commit", "--quiet", "-m", "box fix"]);
      yield* git(boxRepo, ["checkout", "--quiet", "main"]);

      const failed = yield* a.handoff
        .start({ threadId, environmentId: box.environmentId })
        .pipe(Effect.flip);
      expect(failed.message).toContain("commits the handed-off work lacks");
      const here = yield* a.orchestrator.getThreadProjection(threadId);
      expect(here.thread.handoff).toMatchObject({ state: "failed" });
      // Released: the thread takes turns here again.
      yield* a.orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:send:after-failure"),
        threadId,
        messageId: MessageId.make("message:after-failure"),
        text: "Keep going here then.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      // Nothing was created on the box.
      expect(
        (yield* b.orchestrator.getShellSnapshot()).threads.filter((shell) =>
          shell.title.includes("Flaky"),
        ),
      ).toEqual([]);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a refused retry of a move whose import reply was lost releases the source thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      // The box has its own commit on the branch, so it refuses every import.
      yield* git(laptopRepo, ["checkout", "--quiet", "-b", "fix/login"]);
      yield* fileSystem.writeFileString(path.join(laptopRepo, "app.ts"), "export const v = 2;\n");
      yield* git(laptopRepo, ["commit", "--quiet", "-am", "laptop fix"]);
      yield* git(boxRepo, ["checkout", "--quiet", "-b", "fix/login"]);
      yield* fileSystem.writeFileString(path.join(boxRepo, "box.ts"), "export const b = 1;\n");
      yield* git(boxRepo, ["add", "."]);
      yield* git(boxRepo, ["commit", "--quiet", "-m", "box fix"]);
      yield* git(boxRepo, ["checkout", "--quiet", "main"]);
      // What an earlier attempt whose import reply was lost leaves behind.
      yield* a.orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("command:handoff:fenced"),
        threadId,
        expected: null,
        handoff: {
          state: "departing",
          handoffId: "fenced-move",
          environmentId: box.environmentId,
          label: "Box",
          projectId: ProjectId.make("project:box"),
          confirmingImport: true,
        },
      });

      yield* a.handoff.start_();
      yield* until(a.orchestrator, threadId, ({ thread }) => thread.handoff?.state === "failed");
      expect(
        (yield* b.orchestrator.getShellSnapshot()).threads.filter((shell) =>
          shell.title.includes("Flaky"),
        ),
      ).toEqual([]);

      // Dismissing the failure clears it on the thread, so it closes on every client.
      yield* a.handoff.cancel({ threadId, handoffId: "fenced-move" });
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toBeUndefined();
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a move a restart left on an archived thread settles once it is unarchived", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* createThread(a, laptopRepo);
      yield* a.orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("command:handoff:archived"),
        threadId,
        expected: null,
        handoff: {
          state: "departing",
          handoffId: "archived-move",
          environmentId: box.environmentId,
          label: "Box",
          projectId: ProjectId.make("project:box"),
          confirmingImport: true,
        },
      });
      // A move to an environment that is gone fails at once, which marks the sweep's pass.
      const active = ThreadId.make("thread:laptop-active");
      yield* createThread(a, laptopRepo, active);
      yield* a.orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("command:handoff:active"),
        threadId: active,
        expected: null,
        handoff: {
          state: "departing",
          handoffId: "active-move",
          environmentId: EnvironmentId.make("environment-gone"),
          label: "Gone",
        },
      });
      yield* a.orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("command:archive"),
        threadId,
      });

      yield* a.handoff.start_();
      yield* until(a.orchestrator, active, ({ thread }) => thread.handoff?.state !== "departing");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
        "departing",
      );
      yield* a.orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("command:unarchive"),
        threadId,
      });
      yield* until(a.orchestrator, threadId, ({ thread }) => thread.handoff?.state !== "departing");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a stalled upload does not block another thread's accepted move", () =>
  Effect.gen(function* () {
    const nativeFetch = yield* FetchHttpClient.Fetch;
    const uploadStarted = Promise.withResolvers<void>();
    let stalled = false;
    const fetch: typeof nativeFetch = (input, init) => {
      if (
        !stalled &&
        new URL(String(input)).pathname.startsWith(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`)
      ) {
        stalled = true;
        uploadStarted.resolve();
        return new Promise((_, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return nativeFetch(input, init);
    };
    yield* Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo, origin, forgeUrl } = yield* makeRepos;
        yield* git(laptopRepo, ["checkout", "-qb", "move-branch"]);
        const healthyRepo = path.join(root, "healthy");
        yield* git(root, ["clone", "--quiet", origin, healthyRepo]);
        yield* git(healthyRepo, ["remote", "set-url", "origin", forgeUrl]);
        yield* git(healthyRepo, ["config", `url.${origin}.insteadOf`, forgeUrl]);
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const healthy = descriptorOf("environment-healthy", "Healthy box");
        const secondServer = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
        const c = yield* serveBox(
          healthyRepo,
          path.join(root, "healthy-state"),
          turns,
          undefined,
          healthy,
        ).pipe(Effect.provideContext(secondServer));
        const releases = yield* Queue.unbounded<void>();
        const a = yield* makeLaptop(laptopRepo, turns, Queue.take(releases));
        yield* linkTo(a.links, b, "full-access");
        yield* linkTo(a.links, c, "full-access");
        yield* a.handoff.start_();

        const acceptDuringTurn = Effect.fnUntraced(function* (
          id: ThreadId,
          environmentId: EnvironmentId,
        ) {
          yield* createThread(a, laptopRepo, id);
          yield* a.orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:send:${id}`),
            threadId: id,
            messageId: MessageId.make(`message:${id}`),
            text: "Move this thread after you finish.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });
          yield* until(a.orchestrator, id, (p) => p.runs.some((run) => run.status === "running"));
          yield* a.handoff.propose(
            {
              environmentId: laptop.environmentId,
              requestNamespace: id,
              thread: {
                threadId: id,
                providerSessionId: id,
                providerInstanceId: modelSelection.instanceId,
              },
              client: undefined,
              capabilities: new Set(["orchestration"]),
              issuedAt: 0,
            },
            { environmentId },
          );
          const { turnItems } = yield* a.orchestrator.getThreadProjection(id);
          const card = turnItems.find((item) => item.type === "handoff_request");
          if (card === undefined) return yield* Effect.die("No move card");
          const move = yield* a.handoff.start({
            threadId: id,
            environmentId,
            projectId: ProjectId.make("project:box"),
            turnItemId: card.id,
          });
          expect(move.state).toBe("pending");
          yield* Queue.offer(releases, undefined);
        });

        yield* acceptDuringTurn(threadId, box.environmentId);
        yield* Effect.promise(() => uploadStarted.promise);
        const second = ThreadId.make("thread:laptop-other");
        yield* acceptDuringTurn(second, healthy.environmentId);
        yield* idle(a.orchestrator, second);
        yield* until(a.orchestrator, second, (p) => p.thread.handoff?.state === "departed").pipe(
          Effect.timeoutOption("10 seconds"),
        );
        const { thread } = yield* a.orchestrator.getThreadProjection(second);
        expect(thread.handoff?.state).toBe("departed");
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "an agent's move waits for the user to accept and for its turn to end, and a message before then cancels it",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        yield* git(boxRepo, ["remote", "remove", "origin"]);
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        // The laptop's turns stay open until the test lets one finish; each
        // release lets exactly one waiting turn end.
        const releases = yield* Queue.unbounded<void>();
        const hold = Queue.take(releases);
        const releaseTurn = Queue.offer(releases, undefined);
        const a = yield* makeLaptop(laptopRepo, turns, hold);
        yield* linkTo(a.links, b, "full-access");
        yield* a.handoff.start_();
        yield* createThread(a, laptopRepo);
        expect((yield* a.handoff.options(threadId)).options).toMatchObject([
          { environmentId: box.environmentId, projectId: null, projectSelectionRequired: true },
        ]);
        const send = (id: string, text: string) =>
          a.orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:send:${id}`),
            threadId,
            messageId: MessageId.make(`message:${id}`),
            text,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });
        const handoffState = a.orchestrator
          .getThreadProjection(threadId)
          .pipe(Effect.map((projection) => projection.thread.handoff?.state ?? null));
        // The agent only asks, with a card in its turn; the user answers it in a client.
        const askToMove = a.handoff.propose(
          {
            environmentId: laptop.environmentId,
            requestNamespace: "test",
            thread: {
              threadId,
              providerSessionId: "session",
              providerInstanceId: modelSelection.instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 0,
          },
          {
            environmentId: EnvironmentId.make("unlinked-suggestion"),
            continuationPrompt: "SELF_HANDOFF_CONTINUE: run the e2e suite there.",
          },
        );
        const cards = a.orchestrator
          .getThreadProjection(threadId)
          .pipe(
            Effect.map((projection) =>
              projection.turnItems.flatMap((item) =>
                item.type === "handoff_request"
                  ? [{ id: item.id, status: item.handoffStatus }]
                  : [],
              ),
            ),
          );
        const openCard = cards.pipe(
          Effect.map((all) => all.filter((card) => card.status === "pending")),
          Effect.flatMap((open) =>
            open.length === 1 ? Effect.succeed(open[0]!.id) : Effect.die("not one open card"),
          ),
        );
        const accept = Effect.flatMap(openCard, (turnItemId) =>
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            projectId: ProjectId.make("project:box"),
            turnItemId,
          }),
        );
        const runTurn = (id: string, text: string) =>
          send(id, text).pipe(
            Effect.andThen(
              until(a.orchestrator, threadId, (projection) =>
                projection.runs.some((run) => run.status === "running"),
              ),
            ),
          );

        // Mid-turn, the agent asks to move: nothing moves yet.
        yield* runTurn("turn-1", "Wrap up and move this to the box.");
        expect(yield* askToMove).toMatchObject({ environmentId: "unlinked-suggestion" });
        expect(yield* handoffState).toBe(null);
        expect((yield* accept).state).toBe("pending");
        expect((yield* cards).map((card) => card.status)).toEqual(["accepted"]);
        const [accepted] = (yield* a.orchestrator.getThreadProjection(threadId)).turnItems.filter(
          (item) => item.type === "handoff_request",
        );
        if (accepted?.runId == null || accepted.nodeId == null) {
          return yield* Effect.die("The accepted card lost its run or node.");
        }
        const lateDecline = yield* Effect.flip(
          a.orchestrator.dispatch({
            type: "handoff_request.record",
            commandId: CommandId.make("command:handoff:late-decline"),
            threadId,
            runId: accepted.runId,
            nodeId: accepted.nodeId,
            turnItemId: accepted.id,
            handoffStatus: "declined",
          }),
        );
        expect(lateDecline).toMatchObject({
          cause: "This request to move the thread was already answered.",
        });
        // An agent the user works through steers the same turn before it ends:
        // new instructions win.
        yield* until(a.orchestrator, threadId, (projection) =>
          projection.providerTurns.some((turn) => turn.status === "running"),
        );
        const running = (yield* a.orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.status === "running",
        );
        if (running === undefined) return yield* Effect.die("no running turn");
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "agent",
          creationSource: "web",
          commandId: CommandId.make("command:send:steer"),
          threadId,
          messageId: MessageId.make("message:steer"),
          text: "Actually, stay here.",
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: running.id },
        });
        yield* releaseTurn;
        yield* until(
          a.orchestrator,
          threadId,
          (projection) => projection.thread.handoff === undefined,
        );
        yield* idle(a.orchestrator, threadId);
        expect(yield* handoffState).toBe(null);

        // A message queued behind the turn calls the move off too, and then gets its turn.
        yield* runTurn("turn-queued", "Ask once more.");
        yield* askToMove;
        expect((yield* accept).state).toBe("pending");
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:send:queued"),
          threadId,
          messageId: MessageId.make("message:queued"),
          text: "Do this here instead.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
        });
        yield* releaseTurn;
        yield* until(
          a.orchestrator,
          threadId,
          (projection) =>
            projection.thread.handoff === undefined &&
            projection.runs.some(
              (run) => run.userMessageId === "message:queued" && run.status === "running",
            ),
        );
        yield* releaseTurn;
        yield* idle(a.orchestrator, threadId);

        // Declined, the thread stays and the card cannot be answered again. A newer ask
        // replaces one still open.
        yield* runTurn("turn-2", "Ask again.");
        yield* askToMove;
        const declined = yield* openCard;
        yield* a.handoff.cancel({ threadId, turnItemId: declined });
        const rejectedMove = yield* Effect.flip(
          a.orchestrator.dispatch({
            type: "thread.handoff.update",
            commandId: CommandId.make("command:handoff:declined"),
            threadId,
            expected: null,
            handoff: {
              state: "pending",
              handoffId: "declined-move",
              environmentId: box.environmentId,
              label: "Box",
              projectId: ProjectId.make("project:box"),
              acceptedAt: "2026-01-01T00:00:00.000Z",
            },
            acceptRequestId: declined,
          }),
        );
        expect(rejectedMove).toMatchObject({
          cause: "This request to move the thread was already answered.",
        });
        expect(yield* handoffState).toBe(null);
        expect(
          yield* Effect.flip(a.handoff.cancel({ threadId, turnItemId: declined })),
        ).toMatchObject({ reason: "refused" });
        yield* askToMove;
        yield* askToMove;
        expect((yield* cards).map((card) => card.status)).toEqual([
          "accepted",
          "accepted",
          "declined",
          "cancelled",
          "pending",
        ]);
        // An unanswered ask moves nothing and holds nothing up: the thread still takes turns.
        yield* releaseTurn;
        yield* idle(a.orchestrator, threadId);
        expect(yield* handoffState).toBe(null);
        yield* runTurn("turn-3", "Now move it.");
        // Accepted with nothing after it: it moves once the turn ends.
        expect((yield* accept).state).toBe("pending");
        // Settling it while the turn still runs, as a restart's sweep does, leaves it waiting.
        yield* a.handoff.settle(threadId);
        expect(yield* handoffState).toBe("pending");
        yield* releaseTurn;
        yield* until(
          a.orchestrator,
          threadId,
          (projection) => projection.thread.handoff?.state === "departed",
        );
        const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
        if (moved?.state !== "departed") return yield* Effect.die("not departed");
        yield* idle(b.orchestrator, moved.threadId);
        // The box's first turn is the agent's own continuation.
        expect((yield* Ref.get(turns)).at(-1)?.text).toContain("SELF_HANDOFF_CONTINUE");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("a move accepted while startup recovery runs departs when its turn ends", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      yield* git(boxRepo, ["remote", "remove", "origin"]);
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const turnEnds = yield* Deferred.make<void>();
      // The startup sweep stops once it has seen the turn still running.
      const sweepSawTurn = yield* Deferred.make<void>();
      const sweepResumes = yield* Deferred.make<void>();
      const pauseSweep = yield* Ref.make(false);
      const a = yield* makeLaptop(
        laptopRepo,
        turns,
        Deferred.await(turnEnds),
        undefined,
        undefined,
        undefined,
        undefined,
        Ref.getAndSet(pauseSweep, false).pipe(
          Effect.flatMap((pause) =>
            pause
              ? Deferred.succeed(sweepSawTurn, undefined).pipe(
                  Effect.andThen(Deferred.await(sweepResumes)),
                )
              : Effect.void,
          ),
        ),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* createThread(a, laptopRepo);
      yield* a.orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:send:startup"),
        threadId,
        messageId: MessageId.make("message:startup"),
        text: "Move this to the box.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.some((run) => run.status === "running"),
      );
      yield* a.handoff.propose(
        {
          environmentId: laptop.environmentId,
          requestNamespace: "test",
          thread: {
            threadId,
            providerSessionId: "session",
            providerInstanceId: modelSelection.instanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        },
        { environmentId: box.environmentId, continuationPrompt: "SELF_HANDOFF_CONTINUE" },
      );
      const card = (yield* a.orchestrator.getThreadProjection(threadId)).turnItems.find(
        (item) => item.type === "handoff_request",
      );
      if (card === undefined) return yield* Effect.die("no card");
      const accepted = yield* a.handoff.start({
        threadId,
        environmentId: box.environmentId,
        projectId: ProjectId.make("project:box"),
        turnItemId: card.id,
      });
      expect(accepted.state).toBe("pending");

      yield* Ref.set(pauseSweep, true);
      // The turn ends after the sweep looked and before the server watches turns end.
      yield* a.handoff.start_();
      yield* Deferred.await(sweepSawTurn);
      yield* Deferred.succeed(turnEnds, undefined);
      // Its checkpoint lands too: that settles the run once more, and a watcher would see it.
      yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.every((run) => run.checkpointId != null),
      );
      yield* Deferred.succeed(sweepResumes, undefined);
      yield* until(
        a.orchestrator,
        threadId,
        (projection) => projection.thread.handoff?.state === "departed",
      );
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

const encodeTurnItem = Schema.encodeUnknownEffect(OrchestrationV2TurnItem);
/** A move card as clients built before `failure` decode it. */
const decodeBeforeFailure = Schema.decodeUnknownEffect(
  Schema.Struct({
    type: Schema.Literal("handoff_request"),
    handoffStatus: Schema.Literals(["pending", "accepted", "declined", "cancelled"]),
  }),
);

it.live("an agent's accepted move that then fails does not read as accepted", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-thread-handoff-" });
      // A folder with no commit: the move is refused only once it departs.
      const laptopFolder = path.join(root, "laptop-scratch");
      const boxFolder = path.join(root, "box-scratch");
      yield* fileSystem.makeDirectory(laptopFolder);
      yield* fileSystem.makeDirectory(boxFolder);
      yield* git(laptopFolder, ["init", "--quiet", "--initial-branch=main"]);
      yield* fileSystem.writeFileString(path.join(laptopFolder, "notes.md"), "# findings\n");
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxFolder, path.join(root, "box-state"), turns);
      const releases = yield* Queue.unbounded<void>();
      const a = yield* makeLaptop(laptopFolder, turns, Queue.take(releases));
      yield* linkTo(a.links, b, "full-access");
      yield* a.handoff.start_();
      yield* createThread(a, laptopFolder);
      yield* a.orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:send:move-fails"),
        threadId,
        messageId: MessageId.make("message:move-fails"),
        text: "Move this to the box.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.some((run) => run.status === "running"),
      );
      yield* a.handoff.propose(
        {
          environmentId: laptop.environmentId,
          requestNamespace: "test",
          thread: {
            threadId,
            providerSessionId: "session",
            providerInstanceId: modelSelection.instanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        },
        { environmentId: box.environmentId },
      );
      const card = a.orchestrator.getThreadProjection(threadId).pipe(
        Effect.map((projection) =>
          projection.turnItems.find((item) => item.type === "handoff_request"),
        ),
        Effect.filterOrElse(
          (item) => item !== undefined,
          () => Effect.die("no card"),
        ),
      );
      expect(
        (yield* a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
          turnItemId: (yield* card).id,
        })).state,
      ).toBe("pending");
      yield* Queue.offer(releases, undefined);
      const failed = yield* until(
        a.orchestrator,
        threadId,
        (projection) => projection.thread.handoff?.state === "failed",
      );
      expect(failed.thread.handoff).toMatchObject({ state: "failed" });
      // The agent that asked reads the card, not the thread's move: it must carry the failure.
      const lastError =
        failed.thread.handoff?.state === "failed" ? failed.thread.handoff.lastError : "";
      expect(yield* card).toMatchObject({ handoffStatus: "accepted", failure: lastError });
      // Clients built before `failure` existed still decode the card: they knew only these statuses.
      const encoded = yield* encodeTurnItem(yield* card);
      expect(yield* decodeBeforeFailure(encoded)).toEqual({
        type: "handoff_request",
        handoffStatus: "accepted",
      });
      // The agent ended its turn waiting for the move, so the failure wakes it.
      const woken = yield* until(a.orchestrator, threadId, (projection) =>
        projection.messages.some((message) => message.notification?.outcome === "failed"),
      );
      expect(
        woken.messages.find((message) => message.notification?.outcome === "failed")?.text,
      ).toContain(lastError);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

// Fork: agent auto-move. Over a link the user marked auto-move, an unfenced full-access agent
// moves threads without a card; every other caller still asks.

const agentScope = (
  id: ThreadId,
  client?: McpInvocationContext.McpClientCaller,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: laptop.environmentId,
  requestNamespace: "test",
  thread: {
    threadId: id,
    providerSessionId: "session",
    providerInstanceId: modelSelection.instanceId,
  },
  client,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

/** `t3_thread_handoff`'s auto-move half, as an agent in thread `caller` calls it. */
const agentHandoff = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  scope: McpInvocationContext.McpInvocationScope,
  input: OrchestratorMcpThreadHandoffInput,
) =>
  ForkAutoMove.autoMoveHandoff(input).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(laptopEnv.context),
  );

const allowAutoMove = (laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>) =>
  Context.get(laptopEnv.context, ServerSettings.ServerSettingsService).updateSettings({
    peerLinkAutoMove: { [box.environmentId]: true },
  });

const createThreadWith = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  laptopRepo: string,
  id: ThreadId,
  extra: {
    readonly runtimeMode?: "auto";
    readonly linkOrigin?: OrchestrationV2LinkOrigin;
    readonly delegatedFrom?: OrchestrationV2DelegatedFrom;
  } = {},
) =>
  laptopEnv.orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`command:create:${id}`),
    threadId: id,
    projectId: ProjectId.make("project:laptop"),
    title: "Another thread",
    modelSelection,
    runtimeMode: extra.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: laptopRepo,
    ...(extra.linkOrigin === undefined ? {} : { linkOrigin: extra.linkOrigin }),
    ...(extra.delegatedFrom === undefined ? {} : { delegatedFrom: extra.delegatedFrom }),
  });

/** A provider's own subagent of `parent`, which takes no messages. */
const writeNativeSubagent = (
  laptopEnv: Effect.Success<ReturnType<typeof makeLaptop>>,
  laptopRepo: string,
  id: ThreadId,
  parent: ThreadId,
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    yield* laptopEnv.sink.write({
      events: [
        {
          id: EventId.make(`seed:${id}:created`),
          type: "thread.created",
          threadId: id,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            createdBy: "agent",
            creationSource: "provider",
            id,
            projectId: ProjectId.make("project:laptop"),
            title: "Native subagent",
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: laptopRepo,
            linkedPullRequest: null,
            branchPullRequest: null,
            activeProviderThreadId: null,
            lineage: {
              parentThreadId: parent,
              relationshipToParent: "subagent",
              rootThreadId: parent,
            },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        },
      ],
    });
  });

it.live(
  "auto-move acts only for an unfenced full-access agent over a full-access link it is on for",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(laptopRepo, turns);
        yield* linkTo(a.links, b, "full-access");
        const limited = ThreadId.make("thread:laptop-limited");
        const fenced = ThreadId.make("thread:laptop-fenced");
        const delegated = ThreadId.make("thread:laptop-delegated");
        const native = ThreadId.make("thread:laptop-native-child");
        yield* createThread(a, laptopRepo);
        // A task another environment delegated here, over a full-access link of its own.
        yield* createThreadWith(a, laptopRepo, delegated, {
          linkOrigin: { sessionId: "session-vps", label: "VPS", access: "full-access" },
          delegatedFrom: {
            environmentId: EnvironmentId.make("environment-vps"),
            threadId: ThreadId.make("thread:vps-parent"),
            title: "Parent there",
          },
        });
        yield* writeNativeSubagent(a, laptopRepo, native, threadId);
        yield* createThreadWith(a, laptopRepo, limited, { runtimeMode: "auto" });
        yield* createThreadWith(a, laptopRepo, fenced, {
          linkOrigin: { sessionId: "session-elsewhere", label: "Elsewhere", access: "auto" },
        });
        const toBox = {
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
        };
        const asks = (scope: McpInvocationContext.McpInvocationScope, input = {}) =>
          agentHandoff(a, scope, { ...toBox, ...input }).pipe(
            Effect.map((result) => (result === undefined ? "asks" : result.state)),
          );
        const refusal = (scope: McpInvocationContext.McpInvocationScope, input = {}) =>
          Effect.flip(agentHandoff(a, scope, { ...toBox, ...input })).pipe(
            Effect.map((failure) => failure.message),
          );

        // Off by default: the agent asks, and what only auto-move does is refused.
        expect(yield* asks(agentScope(threadId))).toBe("asks");
        expect(yield* refusal(agentScope(threadId), { threadId: limited })).toContain(
          "Moving another thread needs auto-move. Auto-move is off for Box.",
        );
        expect(yield* refusal(agentScope(threadId), { startContinuation: false })).toContain(
          "needs auto-move",
        );
        expect(
          yield* refusal(agentScope(threadId), {
            startContinuation: false,
            continuationPrompt: "Go on.",
          }),
        ).toContain("not both");

        yield* allowAutoMove(a);
        // On, it still asks for a caller below full access, a fenced one, an outside client, or
        // when no machine is named.
        expect(yield* asks(agentScope(limited))).toBe("asks");
        expect(yield* asks(agentScope(fenced))).toBe("asks");
        expect(
          yield* asks(
            agentScope(threadId, {
              sessionId: "client",
              label: "Outside client",
              access: "full-access",
            }),
          ),
        ).toBe("asks");
        expect(yield* asks(agentScope(threadId), { environmentId: undefined })).toBe("asks");
        // Work another environment started here acts for that environment, never this user.
        expect(yield* asks(agentScope(delegated))).toBe("asks");
        expect(yield* refusal(agentScope(delegated), { threadId: limited })).toContain(
          "another environment",
        );
        // A provider's own subagent takes no message, so nothing may continue it there.
        const nativeRefusal = yield* Effect.flip(
          agentHandoff(a, agentScope(threadId), { ...toBox, threadId: native }),
        );
        expect(nativeRefusal.code).toBe("thread_not_sendable");
        expect((yield* a.orchestrator.getThreadProjection(native)).thread.handoff).toBeUndefined();
        // A thread that arrived over a limited link stays until its user adopts it.
        expect(yield* refusal(agentScope(threadId), { threadId: fenced })).toContain(
          "limited link",
        );
        expect((yield* a.orchestrator.getThreadProjection(fenced)).thread.handoff).toBeUndefined();

        // A link below full access never moves unasked, even when marked.
        yield* linkTo(a.links, b, "auto");
        expect(yield* asks(agentScope(threadId))).toBe("asks");
        expect(yield* refusal(agentScope(threadId), { threadId: limited })).toContain(
          "has auto access",
        );
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("an agent moves another idle thread without a card, settled and quiet there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      // No repository to match on the box: only a named project receives the thread.
      yield* git(boxRepo, ["remote", "remove", "origin"]);
      const boxTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const laptopTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), boxTurns);
      const a = yield* makeLaptop(laptopRepo, laptopTurns);
      yield* linkTo(a.links, b, "full-access");
      yield* allowAutoMove(a);
      yield* seedThread(a, laptopRepo);
      const orchestrator = ThreadId.make("thread:laptop-orchestrator");
      yield* createThreadWith(a, laptopRepo, orchestrator);
      yield* a.orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("command:settle:laptop-login"),
        threadId,
      });

      // A failed move leaves the thread here, untouched and readable.
      const failed = yield* Effect.flip(
        agentHandoff(a, agentScope(orchestrator), {
          environmentId: box.environmentId,
          threadId,
          startContinuation: false,
        }),
      );
      expect(failed.code).toBe("invalid_request");
      const kept = yield* a.orchestrator.getThreadProjection(threadId);
      expect(kept.thread.handoff).toBeUndefined();
      expect(kept.thread.settledOverride).toBe("settled");
      expect(kept.messages.some((message) => message.text.includes("LAPTOP_QUESTION"))).toBe(true);

      // A settled thread lands quietly unless the caller asks it to continue.
      const moved = yield* agentHandoff(a, agentScope(orchestrator), {
        environmentId: box.environmentId,
        projectId: ProjectId.make("project:box"),
        threadId,
      });
      expect(moved).toMatchObject({
        state: "departed",
        environmentId: box.environmentId,
        label: "Box",
        targetThreadId: threadId,
        runId: null,
      });
      if (moved?.state !== "departed" || moved.movedThreadId === undefined) {
        return yield* Effect.die("not departed");
      }
      const there = yield* b.orchestrator.getThreadProjection(moved.movedThreadId);
      expect(there.thread.settledOverride).toBe("settled");
      expect(there.runs).toEqual([]);
      expect(there.messages.some((message) => message.text.includes("LAPTOP_QUESTION"))).toBe(true);
      expect(yield* Ref.get(boxTurns)).toEqual([]);
      const source = yield* a.orchestrator.getThreadProjection(threadId);
      expect(source.thread.handoff).toMatchObject({
        state: "departed",
        threadId: moved.movedThreadId,
      });
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live.each([
  { state: "pinned", olderPeer: false },
  { state: "pinned", olderPeer: true },
  { state: "settled", olderPeer: false },
] as const)(
  "a $state thread keeps that state there unless continued, and moves to an older peer ($olderPeer)",
  ({ state, olderPeer }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(
          laptopRepo,
          turns,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { olderPeerRefuses: olderPeer ? ["settledAt", "pinnedAt"] : [] },
        );
        yield* linkTo(a.links, b, "full-access");
        yield* allowAutoMove(a);
        yield* seedThread(a, laptopRepo);
        const orchestrator = ThreadId.make("thread:laptop-orchestrator");
        yield* createThreadWith(a, laptopRepo, orchestrator);
        yield* a.orchestrator.dispatch(
          state === "pinned"
            ? { type: "thread.pin", commandId: CommandId.make("command:pin"), threadId }
            : { type: "thread.settle", commandId: CommandId.make("command:settle"), threadId },
        );
        // A pinned thread continues there by default; a settled one only when asked to.
        const moved = yield* agentHandoff(a, agentScope(orchestrator), {
          environmentId: box.environmentId,
          threadId,
          ...(state === "settled" ? { startContinuation: true } : {}),
        });
        if (moved?.state !== "departed" || moved.movedThreadId === undefined) {
          return yield* Effect.die("not departed");
        }
        expect(moved.runId).not.toBeNull();
        const there = yield* b.orchestrator.getThreadProjection(moved.movedThreadId);
        if (state === "pinned") expect(there.thread.pinnedAt != null).toBe(!olderPeer);
        // Its continuation run reopens a settled thread there.
        else expect(there.thread.settledOverride).not.toBe("settled");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "an agent's own auto-move waits for its turn, stays quiet across settles, and a message cancels it",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const boxTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const laptopTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), boxTurns);
        const releases = yield* Queue.unbounded<void>();
        const releaseTurn = Queue.offer(releases, undefined);
        const a = yield* makeLaptop(laptopRepo, laptopTurns, Queue.take(releases));
        yield* linkTo(a.links, b, "full-access");
        yield* allowAutoMove(a);
        yield* a.handoff.start_();
        yield* createThread(a, laptopRepo);
        const orchestrator = ThreadId.make("thread:laptop-orchestrator");
        yield* createThreadWith(a, laptopRepo, orchestrator);
        const send = (id: string, text: string, dispatchMode = { type: "start_immediately" }) =>
          a.orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:send:${id}`),
            threadId,
            messageId: MessageId.make(`message:${id}`),
            text,
            attachments: [],
            dispatchMode: dispatchMode as { readonly type: "start_immediately" },
          });
        const runTurn = (id: string, text: string) =>
          send(id, text).pipe(
            Effect.andThen(
              until(a.orchestrator, threadId, (projection) =>
                projection.runs.some((run) => run.status === "running"),
              ),
            ),
          );
        const moveSelf = agentHandoff(a, agentScope(threadId), {
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
          startContinuation: false,
        });

        yield* runTurn("turn-1", "Move yourself to the box.");
        // Another agent cannot move a thread mid-turn.
        expect(
          (yield* Effect.flip(
            agentHandoff(a, agentScope(orchestrator), {
              environmentId: box.environmentId,
              projectId: ProjectId.make("project:box"),
              threadId,
            }),
          )).message,
        ).toBe("The thread is running a turn. Stop it, then move it.");
        // Its own agent can: it moves once the turn ends, with no card.
        expect(yield* moveSelf).toMatchObject({ state: "pending", targetThreadId: threadId });
        const pending = yield* a.orchestrator.getThreadProjection(threadId);
        expect(pending.thread.handoff).toMatchObject({
          state: "pending",
          autoMove: "self",
          startContinuation: false,
        });
        expect(pending.turnItems.filter((item) => item.type === "handoff_request")).toEqual([]);
        // A message queued before the turn ends keeps it here.
        yield* send("queued", "Stay here instead.", { type: "queue_after_active" });
        yield* releaseTurn;
        yield* until(
          a.orchestrator,
          threadId,
          (projection) =>
            projection.thread.handoff === undefined &&
            projection.runs.some(
              (run) => run.userMessageId === "message:queued" && run.status === "running",
            ),
        );
        yield* releaseTurn;
        yield* idle(a.orchestrator, threadId);

        yield* runTurn("turn-2", "Now move.");
        expect(yield* moveSelf).toMatchObject({ state: "pending" });
        // A restart's sweep while the turn runs leaves it waiting, with what it persisted.
        yield* a.handoff.settle(threadId);
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toMatchObject({
          state: "pending",
          startContinuation: false,
        });
        yield* releaseTurn;
        const departed = yield* until(
          a.orchestrator,
          threadId,
          (projection) => projection.thread.handoff?.state === "departed",
        );
        if (departed.thread.handoff?.state !== "departed") return yield* Effect.die("not departed");
        // It landed idle: no continuation run there.
        const there = yield* b.orchestrator.getThreadProjection(departed.thread.handoff.threadId);
        expect(there.runs).toEqual([]);
        expect(yield* Ref.get(boxTurns)).toEqual([]);
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live.each([{ change: "consent" }, { change: "link" }] as const)(
  "an agent's own pending move fails before sending anything once its $change no longer allows it",
  ({ change }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const releases = yield* Queue.unbounded<void>();
        const releaseTurn = Queue.offer(releases, undefined);
        const a = yield* makeLaptop(laptopRepo, turns, Queue.take(releases));
        yield* linkTo(a.links, b, "full-access");
        yield* allowAutoMove(a);
        yield* a.handoff.start_();
        yield* createThread(a, laptopRepo);
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:send:move-me"),
          threadId,
          messageId: MessageId.make("message:move-me"),
          text: "Move yourself to the box.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        yield* until(a.orchestrator, threadId, (projection) =>
          projection.runs.some((run) => run.status === "running"),
        );
        expect(
          yield* agentHandoff(a, agentScope(threadId), {
            environmentId: box.environmentId,
            projectId: ProjectId.make("project:box"),
          }),
        ).toMatchObject({ state: "pending" });

        // The user takes the trust back, or the link loses full access, while the turn runs.
        if (change === "consent") {
          yield* Context.get(a.context, ServerSettings.ServerSettingsService).updateSettings({
            peerLinkAutoMove: { [box.environmentId]: null },
          });
        } else {
          yield* linkTo(a.links, b, "auto");
        }
        yield* releaseTurn;
        const failed = yield* until(
          a.orchestrator,
          threadId,
          (projection) => projection.thread.handoff?.state === "failed",
        );
        const reason = change === "consent" ? "Auto-move is off for Box." : "has auto access";
        expect(failed.thread.handoff).toMatchObject({ state: "failed" });
        if (failed.thread.handoff?.state === "failed") {
          expect(failed.thread.handoff.lastError).toContain(reason);
        }
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
        // The agent ended its turn for the move, so the failure wakes it with the reason.
        const woken = yield* until(a.orchestrator, threadId, (projection) =>
          projection.messages.some((message) => message.notification?.outcome === "failed"),
        );
        expect(
          woken.messages.find((message) => message.notification?.outcome === "failed")?.text,
        ).toContain(reason);
        yield* releaseTurn;
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("archiving a thread while its move packs sends nothing until it is unarchived", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const packing = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const a = yield* makeLaptop(
        laptopRepo,
        turns,
        undefined,
        undefined,
        Deferred.succeed(packing, undefined).pipe(Effect.andThen(Deferred.await(resume))),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* allowAutoMove(a);
      yield* a.handoff.start_();
      yield* seedThread(a, laptopRepo);
      const orchestrator = ThreadId.make("thread:laptop-orchestrator");
      yield* createThreadWith(a, laptopRepo, orchestrator);

      const move = yield* agentHandoff(a, agentScope(orchestrator), {
        environmentId: box.environmentId,
        projectId: ProjectId.make("project:box"),
        threadId,
      }).pipe(Effect.flip, Effect.forkScoped);
      yield* Deferred.await(packing);
      yield* a.orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("command:archive:mid-pack"),
        threadId,
      });
      yield* Deferred.succeed(resume, undefined);
      expect((yield* Fiber.join(move)).message).toBe("Unarchive the thread to move it.");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toMatchObject({
        state: "departing",
      });
      expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);

      // Unarchived, the move resumes and lands.
      yield* a.orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("command:unarchive:mid-pack"),
        threadId,
      });
      yield* until(
        a.orchestrator,
        threadId,
        (projection) => projection.thread.handoff?.state === "departed",
      );
      expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(1);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

/** Counts the bundles that reach the box's upload route, for `FetchHttpClient.Fetch`. */
const countingUploads = Effect.gen(function* () {
  const nativeFetch = yield* FetchHttpClient.Fetch;
  const posted: {
    count: number;
    imports: number;
    after: () => void | Promise<void>;
    /** Answers an import request in place of the box, which then never gets it. */
    answerImport?: (() => Promise<Response>) | undefined;
  } = { count: 0, imports: 0, after: () => {} };
  const decoder = new TextDecoder();
  const fetch: typeof nativeFetch = async (input, init) => {
    const upload = new URL(String(input)).pathname.startsWith(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`);
    // The request with the import itself, not the setup around it. Its body goes as bytes.
    const body = init?.body instanceof Uint8Array ? decoder.decode(init.body) : "";
    if (body.includes('"method":"tools/call"') && body.includes('"name":"t3_thread_import"')) {
      posted.imports++;
      const answer = posted.answerImport?.();
      if (answer !== undefined) return answer;
    }
    const response = await nativeFetch(input, init);
    if (upload) {
      posted.count++;
      await posted.after();
    }
    return response;
  };
  return { posted, fetch };
});

it.live.each([{ landed: false }, { landed: true }])(
  "a move that loses consent after sending its import only reads whether it landed (landed: $landed)",
  ({ landed }) =>
    Effect.gen(function* () {
      const { posted, fetch } = yield* countingUploads;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, laptopRepo, boxRepo } = yield* makeRepos;
          const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
          // Both tries of the import go unanswered: they landed there, or never arrived.
          const lost = yield* Ref.make(landed ? 2 : 0);
          const unreachable = yield* Ref.make(landed ? 0 : 2);
          const a = yield* makeLaptop(
            laptopRepo,
            turns,
            undefined,
            lost,
            undefined,
            undefined,
            undefined,
            undefined,
            { unreachableImports: unreachable },
          );
          yield* linkTo(a.links, b, "full-access");
          yield* allowAutoMove(a);
          yield* seedThread(a, laptopRepo);
          const orchestrator = ThreadId.make("thread:laptop-orchestrator");
          yield* createThreadWith(a, laptopRepo, orchestrator);
          yield* Effect.flip(
            agentHandoff(a, agentScope(orchestrator), {
              environmentId: box.environmentId,
              projectId: ProjectId.make("project:box"),
              threadId,
            }),
          );
          expect(
            (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff,
          ).toMatchObject({ state: "departing", confirmingImport: true });
          expect(posted.count).toBe(1);

          // The user turns auto-move off, and the thread gains work it never agreed to send.
          yield* Context.get(a.context, ServerSettings.ServerSettingsService).updateSettings({
            peerLinkAutoMove: { [box.environmentId]: null },
          });
          yield* fileSystem.writeFileString(path.join(laptopRepo, "after-revoke.txt"), "secret\n");
          yield* a.handoff.settle(threadId);

          const after = yield* a.orchestrator.getThreadProjection(threadId);
          const there = (yield* b.orchestrator.getShellSnapshot()).threads;
          expect(posted.count).toBe(1);
          if (landed) {
            // It was there already: the move is done, with nothing more sent.
            expect(after.thread.handoff?.state).toBe("departed");
            expect(there).toHaveLength(1);
          } else {
            expect(after.thread.handoff).toMatchObject({ state: "failed" });
            if (after.thread.handoff?.state === "failed") {
              expect(after.thread.handoff.lastError).toContain("Auto-move is off for Box.");
            }
            expect(there).toEqual([]);
          }
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(layerTestHost)),
);

it.live.each([{ change: "consent" }, { change: "link" }, { change: "archive" }] as const)(
  "a $change change while the upload is prepared sends no bundle",
  ({ change }) =>
    Effect.gen(function* () {
      const { posted, fetch } = yield* countingUploads;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const { root, laptopRepo, boxRepo } = yield* makeRepos;
          const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
          const whilePrepared = yield* Ref.make<Effect.Effect<void>>(Effect.void);
          const a = yield* makeLaptop(
            laptopRepo,
            turns,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { afterPrepareUpload: Effect.flatten(Ref.getAndSet(whilePrepared, Effect.void)) },
          );
          yield* linkTo(a.links, b, "full-access");
          yield* allowAutoMove(a);
          yield* seedThread(a, laptopRepo);
          const orchestrator = ThreadId.make("thread:laptop-orchestrator");
          yield* createThreadWith(a, laptopRepo, orchestrator);
          yield* Ref.set(
            whilePrepared,
            change === "consent"
              ? Context.get(a.context, ServerSettings.ServerSettingsService)
                  .updateSettings({ peerLinkAutoMove: { [box.environmentId]: null } })
                  .pipe(Effect.orDie, Effect.asVoid)
              : change === "link"
                ? linkTo(a.links, b, "auto").pipe(Effect.orDie, Effect.asVoid)
                : a.orchestrator
                    .dispatch({
                      type: "thread.archive",
                      commandId: CommandId.make("command:archive:prepared"),
                      threadId,
                    })
                    .pipe(Effect.orDie, Effect.asVoid),
          );
          yield* Effect.flip(
            agentHandoff(a, agentScope(orchestrator), {
              environmentId: box.environmentId,
              projectId: ProjectId.make("project:box"),
              threadId,
            }),
          );
          expect(posted.count).toBe(0);
          expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
          // Without consent the move fails; an archived one waits to be unarchived.
          expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
            change === "archive" ? "departing" : "failed",
          );
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(layerTestHost)),
);

it.live("a move archived just before its import resumes once the thread is unarchived", () =>
  Effect.gen(function* () {
    const { posted, fetch } = yield* countingUploads;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        // Once the bundle is sent, the next read of the thread hands it a stale shell: the
        // thread is archived right after the move checked it, so the import step is refused.
        const next = { archive: Effect.void as Effect.Effect<void> };
        const calls = yield* Ref.make<ReadonlyArray<string>>([]);
        const a = yield* makeLaptop(
          laptopRepo,
          turns,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          {
            afterShellRead: (id) =>
              Effect.suspend(() => {
                if (id !== threadId) return Effect.void;
                const archive = next.archive;
                next.archive = Effect.void;
                return archive;
              }),
            toolCalls: calls,
          },
        );
        yield* linkTo(a.links, b, "full-access");
        yield* a.handoff.start_();
        yield* seedThread(a, laptopRepo);
        const archive = a.orchestrator
          .dispatch({
            type: "thread.archive",
            commandId: CommandId.make("command:archive:before-import"),
            threadId,
          })
          .pipe(Effect.orDie, Effect.asVoid);
        posted.after = () => {
          next.archive = archive;
        };

        // The Orchestrator refuses the import step for the archived thread; nothing is imported,
        // and the upload it would have used is dropped there.
        yield* Effect.flip(
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            projectId: ProjectId.make("project:box"),
          }),
        );
        expect(posted.count).toBe(1);
        expect(yield* Ref.get(calls)).not.toContain("t3_thread_import");
        expect(yield* Ref.get(calls)).toContain("t3_attachment_discard");
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toMatchObject({
          state: "departing",
        });
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);

        posted.after = () => {};
        yield* a.orchestrator.dispatch({
          type: "thread.unarchive",
          commandId: CommandId.make("command:unarchive:before-import"),
          threadId,
        });
        yield* until(
          a.orchestrator,
          threadId,
          (projection) => projection.thread.handoff?.state === "departed",
        );
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(1);
        expect(posted.count).toBe(2);
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.provide(layerTestHost)),
);

/** What the move itself calls there as, so a test can act on its uploads. */
const handoffScope = (id: ThreadId): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: laptop.environmentId,
  requestNamespace: `handoff:${id}`,
  thread: {
    threadId: id,
    providerSessionId: `handoff:${id}`,
    providerInstanceId: modelSelection.instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

it.live.each([
  {
    case: "consent goes as the replacement bundle is sent",
    expired: true,
    change: "revoke-on-post",
  },
  {
    case: "consent goes while a retried import goes unanswered",
    expired: false,
    change: "revoke-on-retry",
  },
  {
    case: "the thread is archived with new work after its upload expired",
    expired: true,
    change: "archive",
  },
] as const)(
  "a recovering move sends no new work and creates nothing there when $case",
  ({ expired, change }) =>
    Effect.gen(function* () {
      const { posted, fetch } = yield* countingUploads;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, laptopRepo, boxRepo } = yield* makeRepos;
          const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
          // The import and its immediate retry go unanswered, without reaching the box.
          const unreachable = yield* Ref.make(2);
          const onRetry = { effect: Effect.void as Effect.Effect<void> };
          const a = yield* makeLaptop(
            laptopRepo,
            turns,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {
              unreachableImports: unreachable,
              onUnreachableImport: Effect.suspend(() => onRetry.effect),
            },
          );
          yield* linkTo(a.links, b, "full-access");
          yield* allowAutoMove(a);
          yield* seedThread(a, laptopRepo);
          const orchestrator = ThreadId.make("thread:laptop-orchestrator");
          yield* createThreadWith(a, laptopRepo, orchestrator);
          yield* Effect.flip(
            agentHandoff(a, agentScope(orchestrator), {
              environmentId: box.environmentId,
              projectId: ProjectId.make("project:box"),
              threadId,
            }),
          );
          const sent = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
          if (sent?.state !== "departing" || sent.sentBundle === undefined) {
            return yield* Effect.die("no import was sent");
          }
          expect(posted.count).toBe(1);

          const revoke = Context.get(a.context, ServerSettings.ServerSettingsService)
            .updateSettings({ peerLinkAutoMove: { [box.environmentId]: null } })
            .pipe(Effect.orDie, Effect.asVoid);
          if (expired) {
            // The box forgot the upload, so recovery would have to send the work again.
            yield* Context.get(a.context, PeerForwarding.PeerForwarding)
              .call(
                handoffScope(threadId),
                AttachmentToolkit.tools.t3_attachment_discard,
                box.environmentId,
                { attachmentId: sent.sentBundle.attachmentId },
              )
              .pipe(Effect.orDie);
          }
          yield* fileSystem.writeFileString(path.join(laptopRepo, "later.txt"), "later\n");
          if (change === "revoke-on-post") {
            // The reply to the replacement waits until the user has turned auto-move off.
            const arrived = Promise.withResolvers<void>();
            const reply = Promise.withResolvers<void>();
            posted.after = () => {
              arrived.resolve();
              return reply.promise;
            };
            yield* Effect.promise(() => arrived.promise).pipe(
              Effect.andThen(revoke),
              Effect.andThen(Effect.sync(() => reply.resolve())),
              Effect.forkScoped,
            );
          } else if (change === "revoke-on-retry") {
            yield* Ref.set(unreachable, 1);
            onRetry.effect = revoke;
          } else {
            yield* a.orchestrator.dispatch({
              type: "thread.archive",
              commandId: CommandId.make("command:archive:recovering"),
              threadId,
            });
          }
          yield* a.handoff.settle(threadId);

          expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
          const after = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
          if (change === "archive") {
            // Archived, it sends nothing new and waits; it is not confirmed missing.
            expect(posted.count).toBe(1);
            expect(after?.state).toBe("departing");
          } else {
            expect(posted.count).toBe(change === "revoke-on-post" ? 2 : 1);
            expect(after).toMatchObject({ state: "failed" });
          }
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(layerTestHost)),
);

it.live("a move whose thread cannot be read sends nothing, as if it were archived", () =>
  Effect.gen(function* () {
    const { posted, fetch } = yield* countingUploads;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const unreadable = { now: false, once: true };
        const calls = yield* Ref.make<ReadonlyArray<string>>([]);
        const a = yield* makeLaptop(
          laptopRepo,
          turns,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          {
            // Only the first upload loses access to the thread.
            afterPrepareUpload: Effect.sync(() => {
              if (unreadable.once) unreadable.now = true;
              unreadable.once = false;
            }),
            shellUnreadable: (id) => id === threadId && unreadable.now,
            toolCalls: calls,
          },
        );
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, laptopRepo);
        yield* Effect.flip(
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            projectId: ProjectId.make("project:box"),
          }),
        );
        expect(posted.count).toBe(0);
        expect(yield* Ref.get(calls)).not.toContain("t3_thread_import");
        expect(yield* Ref.get(calls)).toContain("t3_attachment_discard");
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "departing",
        );

        // No unarchive wakes it: the sweep retries it once the thread can be read, packing and
        // sending afresh instead of reusing the upload it dropped.
        unreadable.now = false;
        yield* a.handoff.retryNow();
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "departed",
        );
        expect(posted.count).toBe(1);
        expect(
          (yield* Ref.get(calls)).filter((name) => name === "t3_attachment_prepare_upload"),
        ).toHaveLength(2);
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(1);
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.provide(layerTestHost)),
);

/**
 * A move to the box, Git or No project, whose upload went and whose import and its retry went
 * unanswered without reaching the box: the source waits in `departing`, fenced.
 */
const unansweredMove = (
  kind: "git" | "scratch",
  fork: Omit<NonNullable<Parameters<typeof makeLaptop>[8]>, "unreachableImports"> = {},
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const unreachable = yield* Ref.make(2);
    if (kind === "git") {
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(
        laptopRepo,
        turns,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { ...fork, unreachableImports: unreachable },
      );
      return {
        a,
        b,
        unreachable,
        folder: laptopRepo,
        projectId: ProjectId.make("project:box"),
      };
    }
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-scratch-handoff-" });
    const scratch = path.join(root, "laptop-state", "scratch");
    const folder = path.join(scratch, "login");
    yield* fileSystem.makeDirectory(path.join(folder, "results"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(folder, "results", "notes.md"), "# findings");
    const b = yield* serveBox(root, path.join(root, "box-state"), turns, []);
    const a = yield* makeLaptop(
      path.join(root, "laptop"),
      turns,
      undefined,
      undefined,
      undefined,
      [projectAt("project:laptop", scratch)],
      undefined,
      undefined,
      { ...fork, unreachableImports: unreachable },
    );
    return { a, b, unreachable, folder, projectId: undefined };
  });

const sendUnanswered = (
  moved: Effect.Success<ReturnType<typeof unansweredMove>>,
  start: Effect.Effect<unknown, ThreadHandoffError | OrchestratorMcpFailure>,
) =>
  Effect.gen(function* () {
    yield* linkTo(moved.a.links, moved.b, "full-access");
    yield* Effect.ignore(start);
    const sent = (yield* moved.a.orchestrator.getThreadProjection(threadId)).thread.handoff;
    if (sent?.state !== "departing" || sent.confirmingImport !== true) {
      return yield* Effect.die("the import was not sent");
    }
    return sent;
  });

const importCalls = (calls: Ref.Ref<ReadonlyArray<string>>) =>
  Ref.get(calls).pipe(
    Effect.map((all) => all.filter((name) => name === "t3_thread_import").length),
  );

it.live.each([
  { kind: "git", block: "archive" },
  { kind: "scratch", block: "archive" },
  { kind: "git", block: "unreadable" },
] as const)(
  "a $kind move with an intact upload imports nothing while its thread is $block, then lands",
  ({ kind, block }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<string>>([]);
        const unreadable = { now: false };
        const moved = yield* unansweredMove(kind, {
          toolCalls: calls,
          shellUnreadable: (id) => id === threadId && unreadable.now,
        });
        const { a, b } = moved;
        yield* seedThread(a, moved.folder);
        yield* sendUnanswered(
          moved,
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            ...(moved.projectId === undefined ? {} : { projectId: moved.projectId }),
          }),
        );
        expect(yield* importCalls(calls)).toBe(2);

        // The upload is still pending there, so another import would create the thread.
        const setBlocked = (on: boolean) =>
          block === "unreadable"
            ? Effect.sync(() => {
                unreadable.now = on;
              })
            : a.orchestrator
                .dispatch({
                  type: on ? "thread.archive" : "thread.unarchive",
                  commandId: CommandId.make(`command:${on ? "archive" : "unarchive"}:held`),
                  threadId,
                })
                .pipe(Effect.asVoid);
        yield* setBlocked(true);
        yield* a.handoff.settle(threadId);
        expect(yield* importCalls(calls)).toBe(2);
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "departing",
        );

        yield* setBlocked(false);
        yield* a.handoff.settle(threadId);
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "departed",
        );
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(1);
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live.each([{ change: "unlink" }, { change: "revoke" }] as const)(
  "a move that loses consent ($change) after the import step, before any import, fails here",
  ({ change }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const calls = yield* Ref.make<ReadonlyArray<string>>([]);
        const afterMarker = { effect: Effect.void as Effect.Effect<void> };
        const discarded = yield* Deferred.make<void>();
        // Nothing can be read there either: only knowing that no import went releases the source.
        const unanswered = { now: false };
        const a = yield* makeLaptop(
          laptopRepo,
          turns,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          {
            toolCalls: calls,
            readFails: () => unanswered.now,
            onToolCall: (name) =>
              name === "t3_attachment_discard"
                ? Deferred.succeed(discarded, undefined).pipe(Effect.asVoid)
                : Effect.void,
            afterCommand: (commandId) =>
              commandId.includes(":confirming-import:")
                ? Effect.suspend(() => afterMarker.effect)
                : Effect.void,
          },
        );
        yield* linkTo(a.links, b, "full-access");
        yield* allowAutoMove(a);
        yield* seedThread(a, laptopRepo);
        const orchestrator = ThreadId.make("thread:laptop-orchestrator");
        yield* createThreadWith(a, laptopRepo, orchestrator);
        afterMarker.effect =
          change === "unlink"
            ? a.links.unlink(box.environmentId).pipe(Effect.orDie, Effect.asVoid)
            : Context.get(a.context, ServerSettings.ServerSettingsService)
                .updateSettings({ peerLinkAutoMove: { [box.environmentId]: null } })
                .pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      unanswered.now = true;
                    }),
                  ),
                  Effect.orDie,
                  Effect.asVoid,
                );

        yield* Effect.flip(
          agentHandoff(a, agentScope(orchestrator), {
            environmentId: box.environmentId,
            projectId: ProjectId.make("project:box"),
            threadId,
          }),
        );
        // No import went, so nothing can land there: the source is released, and its upload
        // is dropped where the box still answers.
        yield* Deferred.await(discarded);
        expect(yield* importCalls(calls)).toBe(0);
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
        const failed = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
        expect(failed).toMatchObject({ state: "failed" });
        if (failed?.state === "failed") {
          expect(failed.lastError).toContain(
            change === "unlink" ? "not linked anymore" : "Auto-move is off for Box.",
          );
        }
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live.each([
  { change: "unlink", read: 1 },
  { change: "revoke", read: 1 },
  { change: "unlink", read: 2 },
  { change: "revoke", read: 2 },
] as const)(
  "a move that loses consent ($change) during read $read before the import imports nothing",
  ({ change, read }) =>
    Effect.gen(function* () {
      const { posted, fetch } = yield* countingUploads;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const { root, laptopRepo, boxRepo } = yield* makeRepos;
          const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
          const calls = yield* Ref.make<ReadonlyArray<string>>([]);
          const discarded = yield* Deferred.make<void>();
          const reads = { left: 0 };
          const lose = { effect: Effect.void as Effect.Effect<void> };
          const a = yield* makeLaptop(
            laptopRepo,
            turns,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {
              toolCalls: calls,
              onToolCall: (name) =>
                name === "t3_attachment_discard"
                  ? Deferred.succeed(discarded, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              afterCommand: (commandId) =>
                Effect.sync(() => {
                  if (commandId.includes(":confirming-import:")) reads.left = read;
                }),
              // After the import step the move reads the thread for its own check, then once more
              // as the call there is set up, just before the import is sent.
              afterShellRead: (id) =>
                Effect.suspend(() => {
                  if (id !== threadId || reads.left === 0) return Effect.void;
                  reads.left--;
                  return reads.left === 0 ? lose.effect : Effect.void;
                }),
            },
          );
          yield* linkTo(a.links, b, "full-access");
          yield* allowAutoMove(a);
          yield* seedThread(a, laptopRepo);
          const orchestrator = ThreadId.make("thread:laptop-orchestrator");
          yield* createThreadWith(a, laptopRepo, orchestrator);
          lose.effect =
            change === "unlink"
              ? a.links.unlink(box.environmentId).pipe(Effect.orDie, Effect.asVoid)
              : Context.get(a.context, ServerSettings.ServerSettingsService)
                  .updateSettings({ peerLinkAutoMove: { [box.environmentId]: null } })
                  .pipe(Effect.orDie, Effect.asVoid);

          yield* Effect.ignore(
            agentHandoff(a, agentScope(orchestrator), {
              environmentId: box.environmentId,
              projectId: ProjectId.make("project:box"),
              threadId,
            }),
          );
          yield* Deferred.await(discarded);
          expect(posted.imports).toBe(0);
          expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
          expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
            "failed",
          );
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(layerTestHost)),
);

it.live.each([{ discardFails: false }, { discardFails: true }])(
  "a fresh move held after its bundle went sends a new one with later work once it can be read (discard fails: $discardFails)",
  ({ discardFails }) =>
    Effect.gen(function* () {
      const { posted, fetch } = yield* countingUploads;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, laptopRepo, boxRepo } = yield* makeRepos;
          const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
          const unreadable = { now: false };
          const a = yield* makeLaptop(
            laptopRepo,
            turns,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {
              shellUnreadable: (id) => id === threadId && unreadable.now,
              toolFails: (name) => discardFails && name === "t3_attachment_discard",
            },
          );
          yield* linkTo(a.links, b, "full-access");
          yield* seedThread(a, laptopRepo);
          // The thread cannot be read right after its first bundle went, before its import step.
          posted.after = () => {
            if (posted.count === 1) unreadable.now = true;
          };
          yield* Effect.ignore(
            a.handoff.start({
              threadId,
              environmentId: box.environmentId,
              projectId: ProjectId.make("project:box"),
            }),
          );
          expect(posted.count).toBe(1);
          expect(
            (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff,
          ).toMatchObject({ state: "departing" });

          yield* fileSystem.writeFileString(path.join(laptopRepo, "later.txt"), "later\n");
          unreadable.now = false;
          yield* a.handoff.retryNow();
          const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
          if (moved?.state !== "departed") return yield* Effect.die("not departed");
          expect(posted.count).toBe(2);
          expect(posted.imports).toBe(1);
          const there = yield* b.orchestrator.getThreadProjection(moved.threadId);
          expect(
            yield* fileSystem.readFileString(path.join(there.thread.worktreePath!, "later.txt")),
          ).toBe("later\n");
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(layerTestHost)),
);

/** Forgets the move's current No project upload on the box, as a restart there does. */
const expireScratchUpload = (moved: Effect.Success<ReturnType<typeof unansweredMove>>) =>
  Effect.gen(function* () {
    const handoff = (yield* moved.a.orchestrator.getThreadProjection(threadId)).thread.handoff;
    if (handoff?.state !== "departing" || handoff.sentScratch === undefined) {
      return yield* Effect.die("no upload to expire");
    }
    yield* Context.get(moved.a.context, PeerForwarding.PeerForwarding)
      .call(
        handoffScope(threadId),
        AttachmentToolkit.tools.t3_attachment_discard,
        box.environmentId,
        {
          attachmentId: handoff.sentScratch,
        },
      )
      .pipe(Effect.orDie);
  });

it.live.each([
  { block: "archive", at: "prepared" },
  { block: "unreadable", at: "prepared" },
  { block: "archive", at: "saving" },
] as const)(
  "a No project replacement held when $at ($block) saves no id, sends nothing and repacks once the thread is back",
  ({ block, at }) =>
    Effect.gen(function* () {
      const { posted, fetch } = yield* countingUploads;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const commands = yield* Ref.make<ReadonlyArray<string>>([]);
          const calls = yield* Ref.make<ReadonlyArray<string>>([]);
          const state = { unreadable: false, armNext: false, armed: false, refuseSave: false };
          const block_ = { effect: Effect.void as Effect.Effect<void> };
          const moved = yield* unansweredMove("scratch", {
            toolCalls: calls,
            onToolCall: (name) =>
              Effect.sync(() => {
                if (name !== "t3_attachment_prepare_upload" || !state.armNext) return;
                state.armNext = false;
                state.armed = true;
              }),
            shellUnreadable: (id) => id === threadId && state.unreadable,
            // The replacement's upload is prepared: the thread becomes unavailable now, or just
            // after the move checked it, as it saves the replacement.
            afterPrepareUpload: Effect.suspend(() => {
              if (!state.armed || at !== "prepared") return Effect.void;
              state.armed = false;
              return block_.effect;
            }),
            afterShellRead: (id) =>
              Effect.suspend(() => {
                if (id !== threadId || !state.armed || at !== "saving") return Effect.void;
                state.armed = false;
                state.refuseSave = true;
                return block_.effect;
              }),
            refuseCommand: (commandId) =>
              state.refuseSave && commandId.includes(":replace-scratch:"),
            afterCommand: (commandId) => Ref.update(commands, (all) => [...all, commandId]),
          });
          const { a, b } = moved;
          yield* seedThread(a, moved.folder);
          yield* sendUnanswered(
            moved,
            a.handoff.start({ threadId, environmentId: box.environmentId }),
          );
          yield* expireScratchUpload(moved);
          block_.effect =
            block === "unreadable"
              ? Effect.sync(() => {
                  state.unreadable = true;
                })
              : a.orchestrator
                  .dispatch({
                    type: "thread.archive",
                    commandId: CommandId.make("command:archive:replacing"),
                    threadId,
                  })
                  .pipe(Effect.orDie, Effect.asVoid);
          state.armNext = true;
          yield* a.handoff.settle(threadId);
          expect(posted.count).toBe(1);
          expect((yield* Ref.get(commands)).some((id) => id.includes(":replace-scratch:"))).toBe(
            false,
          );
          expect(yield* Ref.get(calls)).toContain("t3_attachment_discard");
          expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
            "departing",
          );

          state.refuseSave = false;
          state.unreadable = false;
          if (block === "archive") {
            yield* a.orchestrator.dispatch({
              type: "thread.unarchive",
              commandId: CommandId.make("command:unarchive:replacing"),
              threadId,
            });
          }
          yield* a.handoff.settle(threadId);
          expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
            "departed",
          );
          expect(posted.count).toBe(2);
          expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(1);
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(layerTestHost)),
);

it.live("a No project replacement whose consent goes as its id is saved sends nothing", () =>
  Effect.gen(function* () {
    const { posted, fetch } = yield* countingUploads;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<string>>([]);
        const onSave = { effect: Effect.void as Effect.Effect<void> };
        const moved = yield* unansweredMove("scratch", {
          toolCalls: calls,
          afterCommand: (commandId) =>
            commandId.includes(":replace-scratch:")
              ? Effect.suspend(() => onSave.effect)
              : Effect.void,
        });
        const { a, b } = moved;
        yield* allowAutoMove(a);
        yield* seedThread(a, moved.folder);
        const orchestrator = ThreadId.make("thread:laptop-orchestrator");
        yield* createThreadWith(a, moved.folder, orchestrator);
        yield* sendUnanswered(
          moved,
          agentHandoff(a, agentScope(orchestrator), { environmentId: box.environmentId, threadId }),
        );
        yield* expireScratchUpload(moved);
        onSave.effect = Context.get(a.context, ServerSettings.ServerSettingsService)
          .updateSettings({ peerLinkAutoMove: { [box.environmentId]: null } })
          .pipe(Effect.orDie, Effect.asVoid);
        yield* a.handoff.settle(threadId);
        expect(posted.count).toBe(1);
        expect(yield* Ref.get(calls)).toContain("t3_attachment_discard");
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "failed",
        );
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.provide(layerTestHost)),
);

it.live("a sent No project replacement is never sent a third time, also after a restart", () =>
  Effect.gen(function* () {
    const { posted, fetch } = yield* countingUploads;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const onSave = { effect: Effect.void as Effect.Effect<void> };
        const moved = yield* unansweredMove("scratch", {
          afterCommand: (commandId) =>
            commandId.includes(":replace-scratch:")
              ? Effect.suspend(() => onSave.effect)
              : Effect.void,
        });
        const { a, b } = moved;
        yield* seedThread(a, moved.folder);
        yield* sendUnanswered(
          moved,
          a.handoff.start({ threadId, environmentId: box.environmentId }),
        );
        yield* expireScratchUpload(moved);
        // The replacement goes, but its import and the retry go unanswered.
        onSave.effect = Ref.set(moved.unreachable, 2);
        yield* a.handoff.settle(threadId);
        expect(posted.count).toBe(2);
        onSave.effect = Effect.void;

        // The box then forgets that replacement too, and this server restarts.
        yield* expireScratchUpload(moved);
        const restarted = yield* a.restart;
        yield* restarted.settle(threadId);
        // The replacement may have been imported, so it is not replaced again.
        expect(posted.count).toBe(2);
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "failed",
        );
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "a move that loses consent while the box renews the session does not send the import again",
  () =>
    Effect.gen(function* () {
      const { posted, fetch } = yield* countingUploads;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const { root, laptopRepo, boxRepo } = yield* makeRepos;
          const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
          const discarded = yield* Deferred.make<void>();
          const a = yield* makeLaptop(
            laptopRepo,
            turns,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {
              onToolCall: (name) =>
                name === "t3_attachment_discard"
                  ? Deferred.succeed(discarded, undefined).pipe(Effect.asVoid)
                  : Effect.void,
            },
          );
          yield* linkTo(a.links, b, "full-access");
          yield* allowAutoMove(a);
          yield* seedThread(a, laptopRepo);
          const orchestrator = ThreadId.make("thread:laptop-orchestrator");
          yield* createThreadWith(a, laptopRepo, orchestrator);
          // The box forgot the session: it answers the import with 404, once the switch is off.
          const arrived = Promise.withResolvers<void>();
          const reply = Promise.withResolvers<Response>();
          posted.answerImport = () => {
            posted.answerImport = undefined;
            arrived.resolve();
            return reply.promise;
          };
          yield* Effect.promise(() => arrived.promise).pipe(
            Effect.andThen(
              Context.get(a.context, ServerSettings.ServerSettingsService).updateSettings({
                peerLinkAutoMove: { [box.environmentId]: null },
              }),
            ),
            Effect.andThen(Effect.sync(() => reply.resolve(new Response(null, { status: 404 })))),
            Effect.forkScoped,
          );
          yield* Effect.ignore(
            agentHandoff(a, agentScope(orchestrator), {
              environmentId: box.environmentId,
              projectId: ProjectId.make("project:box"),
              threadId,
            }),
          );
          yield* Deferred.await(discarded);
          expect(posted.imports).toBe(1);
          expect((yield* b.orchestrator.getShellSnapshot()).threads).toEqual([]);
          expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
            "failed",
          );
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    }).pipe(Effect.provide(layerTestHost)),
);
