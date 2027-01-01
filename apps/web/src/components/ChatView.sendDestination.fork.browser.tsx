import appCss from "~/index.css?inline";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { pastedSecretReference } from "@t3tools/client-runtime/secret-request";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import { activationWorkspace } from "~/forkDesktopAppActivation";
import { draftFanoutSelectionsAtom } from "./chat/chatViewSend";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { openAddProjectToMachine } from "./AddProjectToMachineDialog";
import { openCommandPalette } from "~/commandPaletteBus";
import { watchDeparture } from "~/lib/forkSendDestination";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  publishFakeServerConfig,
} from "../../test/fakeEnvironment";
import { readEnvironment } from "~/state/environments";
import { openApp } from "../../test/openApp";
import { act, stubGlobal } from "../../test/render";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "./chat/preparingComposerImages";
import { prepareDraftCheckout } from "./pullRequest/usePullRequestActions";

// The client keeps `t3.json` and the branches of a folder, and the folder has the title of the
// project. So each test has titles of its own, or a later test finds nothing to wait for.
const editor = page.getByTestId("composer-editor");
const send = page.getByRole("button", { name: "Submit message" });
const changed = page.getByText(/^Draft changed while preparing/).first();
/** Waits until the message left, or stayed with a notice that says why. */
const sentOrKept = (sent: ReadonlyArray<string>) =>
  vi.waitFor(() => expect(sent.length > 0 || changed.query() !== null).toBe(true));
const text = (value: string) => userEvent.click(editor).then(() => userEvent.keyboard(value));

async function startTest() {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1400, 900);
  // Long lists render only the rows that fit, which needs the styles.
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  // Each project asks for its icon. The client has a few such requests open at once, so the ones
  // that the fake leaves unanswered would block the uploads of later tests.
  const assets = answerRpc(WS_METHODS.assetsCreateUrl, () => Effect.die("No assets here"));
  return {
    [Symbol.asyncDispose]: async () => {
      assets[Symbol.dispose]();
      style.remove();
      await page.viewport(innerWidth, innerHeight);
    },
  };
}

/** Every message that left, as `machine project folder: text`. */
function recordLaunches() {
  const sent: string[] = [];
  const { promise: over, resolve: end } = Promise.withResolvers<void>();
  const answer = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (
      {
        projectId,
        workspaceStrategy: strategy,
        initialMessage,
      }: Pick<OrchestrationV2ThreadLaunchInput, "projectId" | "workspaceStrategy"> & {
        readonly initialMessage?: { readonly text: string };
      },
      environmentId,
    ) => {
      const folder =
        "worktreePath" in strategy && strategy.worktreePath ? strategy.worktreePath : strategy.type;
      sent.push(`${environmentId} ${projectId} ${folder}: ${initialMessage?.text}`);
      // Launches that nobody ever answers would block the messages of later tests.
      return Effect.promise(() => over).pipe(Effect.andThen(Effect.die("The test is over")));
    },
  );
  return {
    sent,
    [Symbol.dispose]: () => {
      end();
      answer[Symbol.dispose]();
    },
  };
}

const noFile = { relativePath: "t3.json", contents: "", byteLength: 0, exists: false };
const answerRefs = () =>
  answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );

const image = new File(["png"], "shot.png", { type: "image/png" });
const holdImage = (draftId: DraftId) =>
  act(() =>
    addPreparingComposerImages(draftId, [
      { id: "shot", name: image.name, file: image, hidden: false },
    ]),
  );
/** The wait is over. The image itself is left out, so that no upload stands before the launch. */
const finishImage = (draftId: DraftId) =>
  act(() => removePreparingComposerImages(draftId, new Set(["shot"])));

/** Pairs a second machine that has the same projects. */
async function pairMachine(id: string, connectionId = `bearer:${id}`) {
  const environmentId = EnvironmentId.make(id);
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId, label: id, connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId,
        label: id,
        httpBaseUrl: "http://other.test",
        wsBaseUrl: "ws://other.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  return {
    environmentId,
    [Symbol.asyncDispose]: async () => {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, environmentId);
    },
  };
}

type Checkout = Parameters<typeof prepareDraftCheckout>[3];
const pullRequestCheckout = (worktreePath: string): Awaited<Checkout> =>
  ({
    _tag: "Success",
    value: {
      branch: "pr-1",
      worktreePath,
      isOnPullRequestHead: true,
      pullRequest: { url: "https://github.com/owner/repo/pull/1" },
    },
  }) as Awaited<Checkout>;

it("a checkout that finishes late leaves the draft where the user opened it since", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-late-checkout");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "late" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  using launches = recordLaunches();
  await using app = await openApp("/");
  const project = { environmentId: ENVIRONMENT_ID, projectId };
  const newThread = createNewThreadHandler(app.router);
  // As `t3 app <path>` opens it. Null is the own folder of the project.
  const openPath = (checkout: { worktreePath: string; branch: string } | null) =>
    act(() => newThread(project, activationWorkspace(project, checkout, app.router)));

  for (const [checkout, folder] of [
    [{ worktreePath: "/worktrees/opened-since", branch: "since" }, "/worktrees/opened-since"],
    [null, "root"],
    // The same folder again is a choice too, although it changes nothing in the draft.
    [{ worktreePath: "/worktrees/same", branch: "same" }, "/worktrees/same"],
  ] as const) {
    const { draftId } = (await act(() => newThread(project, { environmentSelection: "manual" })))!;
    if (folder === "/worktrees/same") await openPath(checkout);
    const late = Promise.withResolvers<Awaited<Checkout>>();
    const prepared = prepareDraftCheckout(draftId, project, "worktree", late.promise);
    expect((await openPath(checkout))?.draftId).toBe(draftId);
    await text(`into ${folder}`);
    await act(async () => {
      late.resolve(pullRequestCheckout("/worktrees/pull-request"));
      await prepared;
    });
    expect((await prepared)._tag).toBe("Cancelled");
    await send.click();
    await vi.waitFor(() =>
      expect(launches.sent.at(-1)).toBe(`${ENVIRONMENT_ID} ${projectId} ${folder}: into ${folder}`),
    );
  }
  expect(launches.sent).toHaveLength(3);
});

it("a message that waits for its image stays here once the user picks another machine", async () => {
  await using _start = await startTest();
  const repositoryIdentity = {
    canonicalKey: "github.com/render/two-machines",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/render/two-machines",
    },
  };
  const projectId = ProjectId.make("project-two-machines");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "both", repositoryIdentity }],
  });
  const loaded = Promise.withResolvers<void>();
  using _files = answerRpc(WS_METHODS.projectsReadFile, (_input: never, environmentId) =>
    Effect.promise(async () => {
      if (environmentId !== ENVIRONMENT_ID) await loaded.promise;
      return noFile;
    }),
  );
  using _refs = answerRefs();
  using launches = recordLaunches();
  await using app = await openApp("/");
  await using other = await pairMachine("environment-picked-late");
  const project = { environmentId: ENVIRONMENT_ID, projectId };
  const { draftId } = (await act(() =>
    createNewThreadHandler(app.router)(project, { environmentSelection: "manual" }),
  ))!;

  await text("run on the other one");
  await holdImage(draftId);
  await userEvent.keyboard("{Enter}");
  const held = page.getByRole("button", { name: "Sending when ready" });
  await expect.element(held).toBeVisible();
  await userEvent.click(page.getByRole("combobox", { name: "Run on" }));
  // The fake gives both machines one name. The first is this one.
  await userEvent.click(page.getByRole("option", { name: "Render scenarios" }).nth(1));
  // The image is ready first, while the picked machine still loads.
  await finishImage(draftId);
  await sentOrKept(launches.sent);
  expect(launches.sent).toEqual([]);
  loaded.resolve();
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.environmentId).toBe(
      other.environmentId,
    ),
  );
  await expect.element(editor).toHaveTextContent("run on the other one");

  await send.click();
  await vi.waitFor(() => expect(launches.sent).toHaveLength(1));
  expect(launches.sent[0]).toMatch(`${other.environmentId} ${projectId} `);
});

it("a held message follows its draft when auto balance leaves a machine that is gone", async () => {
  await using _start = await startTest();
  const repositoryIdentity = {
    canonicalKey: "github.com/render/balanced",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/render/balanced",
    },
  };
  const projectId = ProjectId.make("project-balanced");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "balanced", repositoryIdentity }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  using _resources = answerRpc(WS_METHODS.serverGetHostResources, (_input, environmentId) =>
    Effect.succeed({
      sampledAt: 0,
      cpuUtilization: environmentId === ENVIRONMENT_ID ? 0.9 : 0.1,
      cpuCount: 8,
      availableMemoryBytes: 8_000,
      totalMemoryBytes: 16_000,
    }),
  );
  using launches = recordLaunches();
  await using app = await openApp("/");
  __setClientSettingsForTests({ ...getClientSettings(), loadBalancingEnabled: true });
  for (const [round, leaves] of [true, false].entries()) {
    await using other = await pairMachine(`environment-balanced-${round}`);
    const { draftId } = (await act(() =>
      createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId }),
    ))!;
    await vi.waitFor(() => expect(draftOf(draftId).environmentId).toBe(other.environmentId));
    await expect.element(editor).toHaveTextContent("");
    await text(`where there is room ${round}`);
    await holdImage(draftId);
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Sending when ready" })).toBeVisible();
    await runAtomCommand(appAtomRegistry, environmentCatalog.setEnabled, {
      environmentId: other.environmentId,
      enabled: false,
    });
    await vi.waitFor(() => expect(draftOf(draftId).environmentId).toBe(ENVIRONMENT_ID));
    // A choice by hand still ends the wait, also after the automatic move.
    if (!leaves) {
      await userEvent.click(page.getByRole("combobox", { name: "Workspace" }).first());
      await userEvent.click(page.getByRole("option", { name: /^New worktree/ }));
    }
    await finishImage(draftId);
    await sentOrKept(launches.sent.slice(round));
    expect(launches.sent).toEqual([`${ENVIRONMENT_ID} ${projectId} root: where there is room 0`]);
    if (!leaves) await expect.element(editor).toHaveTextContent("where there is room 1");
  }
});

it("a held message starts again when auto balance moves its draft away and back", async () => {
  await using _start = await startTest();
  const repositoryIdentity = {
    canonicalKey: "github.com/render/round-trip",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/render/round-trip",
    },
  };
  const projectId = ProjectId.make("project-round-trip");
  const elsewhere = ProjectId.make("project-round-trip-other");
  using _environment = installFakeEnvironment([], {
    extraProjects: [
      { id: projectId, title: "round-trip", repositoryIdentity },
      { id: elsewhere, title: "round-trip-other" },
    ],
  });
  const first = EnvironmentId.make("environment-round-trip-0");
  const settings = Promise.withResolvers<void>();
  using _files = answerRpc(WS_METHODS.projectsReadFile, (_input: never, environmentId) =>
    Effect.promise(async () => {
      if (environmentId !== first) return noFile;
      await settings.promise;
      const contents = '{"defaultThreadEnvMode":"worktree"}';
      return { ...noFile, contents, byteLength: contents.length, exists: true };
    }),
  );
  using _refs = answerRefs();
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using _resources = answerRpc(WS_METHODS.serverGetHostResources, () =>
    Effect.succeed({
      sampledAt: 0,
      cpuUtilization: 0.1,
      cpuCount: 8,
      availableMemoryBytes: 8_000,
      totalMemoryBytes: 16_000,
    }),
  );
  using launches = recordLaunches();
  await using app = await openApp("/");
  __setClientSettingsForTests({
    ...getClientSettings(),
    loadBalancingEnabled: true,
    loadBalancingWeights: { [ENVIRONMENT_ID]: 0 },
  });
  await using _first = await pairMachine(first);
  await using second = await pairMachine("environment-round-trip-1");
  const turn = (environmentId: EnvironmentId, enabled: boolean) =>
    runAtomCommand(appAtomRegistry, environmentCatalog.setEnabled, { environmentId, enabled });
  const store = useComposerDraftStore.getState();
  // With another draft on screen, the message must not leave from there.
  for (const opensOther of [true, false]) {
    const draftId = `draft-round-trip-${opensOther}` as DraftId;
    const message = `there and back ${opensOther}`;
    store.setProjectDraftThreadId({ environmentId: first, projectId }, draftId, {
      threadId: ThreadId.make(`thread-round-trip-${opensOther}`),
      envMode: "local",
      environmentSelection: "auto",
      loadBalancedEnvironmentId: first,
    });
    await turn(second.environmentId, false);
    await act(() => app.router.navigate({ to: "/draft/$draftId", params: { draftId } }));
    await expect.element(editor).toHaveTextContent("");
    await text(message);
    await holdImage(draftId);
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Sending when ready" })).toBeVisible();
    await turn(second.environmentId, true);
    await turn(first, false);
    await vi.waitFor(() => expect(draftOf(draftId).environmentId).toBe(second.environmentId));
    await turn(first, true);
    await turn(second.environmentId, false);
    await vi.waitFor(() => expect(draftOf(draftId).environmentId).toBe(first));
    if (opensOther) {
      await act(() =>
        createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId: elsewhere }),
      );
      await expect.element(editor).toHaveTextContent("");
      await finishImage(draftId);
      await sentOrKept(launches.sent);
      expect(launches.sent).toEqual([]);
      expect(store.getComposerDraft(draftId)?.prompt).toBe(message);
      continue;
    }
    await finishImage(draftId);
    // The settings of the first machine are read again, and the message waits for them.
    await expect
      .element(page.getByRole("button", { name: "Sending when ready" }))
      .not.toBeInTheDocument();
    expect(launches.sent).toEqual([]);
    settings.resolve();
    await vi.waitFor(() =>
      expect(launches.sent).toEqual([`${first} ${projectId} worktree: ${message}`]),
    );
  }
});

it("a message that waits for the workspace approval stays here once its draft moves", async () => {
  await using _start = await startTest();
  const from = ProjectId.make("project-approval-from");
  const to = ProjectId.make("project-approval-to");
  using _environment = installFakeEnvironment([], {
    settings: { defaultThreadEnvMode: "worktree" },
    extraProjects: [
      { id: from, title: "approval-from" },
      { id: to, title: "approval-to" },
    ],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  const read = Promise.withResolvers<void>();
  const reads: string[] = [];
  using _layoutCommands = answerRpc(
    WS_METHODS.workspaceLayoutCommands,
    ({ projectId }: { readonly projectId: string }) => {
      reads.push(projectId);
      return Effect.promise(() => read.promise).pipe(Effect.as({ commands: [] }));
    },
  );
  using launches = recordLaunches();
  await using app = await openApp("/");
  await act(() =>
    createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId: from }),
  );

  // A background send keeps the project picker on screen while it waits.
  await text("start in docs{ControlOrMeta>}{Enter}{/ControlOrMeta}");
  await vi.waitFor(() => expect(reads).toEqual([from]));
  await userEvent.click(page.getByRole("combobox", { name: "approval-from" }));
  await userEvent.click(page.getByRole("option", { name: /approval-to$/ }));
  await expect.element(page.getByRole("combobox", { name: "approval-to" })).toBeVisible();
  read.resolve();
  await sentOrKept(launches.sent);
  expect(launches.sent).toEqual([]);
  await expect.element(editor).toHaveTextContent("start in docs");

  await send.click();
  await vi.waitFor(() => expect(launches.sent).toHaveLength(1));
  expect(launches.sent[0]).toMatch(`${ENVIRONMENT_ID} ${to} `);
});

const background = "{ControlOrMeta>}{Enter}{/ControlOrMeta}";
const draftOf = (draftId: DraftId) => useComposerDraftStore.getState().getDraftSession(draftId)!;

it("a checkout from the dialog leaves the draft where the user opened it since", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-dialog-checkout");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "dialog" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  const pullRequest = {
    number: 1,
    title: "pr-1",
    url: "https://github.com/owner/repo/pull/1",
    baseBranch: "main",
    headBranch: "pr-1",
    state: "open",
  };
  using _resolve = answerRpc(WS_METHODS.gitResolvePullRequest, () =>
    Effect.succeed({ pullRequest }),
  );
  // The checkout waits its turn behind these, which the fake would leave unanswered.
  using _status = answerRpc(WS_METHODS.vcsRefreshStatus, () => Effect.die("No status here"));
  using _branch = answerRpc(WS_METHODS.vcsRefreshBranch, () => Effect.die("No branch here"));
  const late = Promise.withResolvers<void>();
  const checkouts: unknown[] = [];
  using _checkout = answerRpc(WS_METHODS.gitPreparePullRequestThread, (input: unknown) => {
    checkouts.push(input);
    return Effect.promise(() => late.promise).pipe(
      Effect.as({
        pullRequest,
        branch: "pr-1",
        worktreePath: "/worktrees/pull-request",
        isOnPullRequestHead: true,
      }),
    );
  });
  using launches = recordLaunches();
  await using app = await openApp("/");
  const project = { environmentId: ENVIRONMENT_ID, projectId };
  const newThread = createNewThreadHandler(app.router);
  const { draftId } = (await act(() => newThread(project)))!;
  await userEvent.click(page.getByRole("combobox", { name: /^Branch: / }).first());
  await userEvent.fill(page.getByPlaceholder("Search refs..."), pullRequest.url);
  await userEvent.click(page.getByRole("option", { name: /^Checkout pull request/ }));
  const dialog = page.getByRole("dialog", { name: /^Checkout pull request/ });
  await dialog.getByRole("button", { name: "Worktree" }).click();
  await vi.waitFor(() => expect(checkouts).toHaveLength(1));

  const since = { worktreePath: "/worktrees/opened-since", branch: "since" };
  await act(() => newThread(project, activationWorkspace(project, since, app.router)));
  late.resolve();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(draftOf(draftId).worktreePath).toBe(since.worktreePath);
  await text("into the later one");
  await send.click();
  await vi.waitFor(() => expect(launches.sent).toHaveLength(1));
  expect(launches.sent[0]).toContain(since.worktreePath);
});

it("a checkout from the dialog stays with the group draft that started it", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-group-dialog");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "group-dialog" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  const pullRequest = {
    number: 1,
    title: "pr-1",
    url: "https://github.com/owner/repo/pull/1",
    baseBranch: "main",
    headBranch: "pr-1",
    state: "open",
  };
  using _resolve = answerRpc(WS_METHODS.gitResolvePullRequest, () =>
    Effect.succeed({ pullRequest }),
  );
  // The checkout waits its turn behind these, which the fake would leave unanswered.
  using _status = answerRpc(WS_METHODS.vcsRefreshStatus, () => Effect.die("No status here"));
  using _branch = answerRpc(WS_METHODS.vcsRefreshBranch, () => Effect.die("No branch here"));
  const late = Promise.withResolvers<void>();
  const checkouts: unknown[] = [];
  using _checkout = answerRpc(WS_METHODS.gitPreparePullRequestThread, (input: unknown) => {
    checkouts.push(input);
    return Effect.promise(() => late.promise).pipe(
      Effect.as({
        pullRequest,
        branch: "pr-1",
        worktreePath: "/worktrees/pull-request",
        isOnPullRequestHead: true,
      }),
    );
  });
  using launches = recordLaunches();
  await using app = await openApp("/");
  const project = { environmentId: ENVIRONMENT_ID, projectId };
  const newThread = createNewThreadHandler(app.router);
  // The project has an ordinary draft too.
  const ordinary = (await act(() => newThread(project)))!;
  const { draftId } = (await act(() =>
    newThread(project, { group: { id: "group-dialog", name: "Launch" } as ThreadGroup }),
  ))!;
  expect(draftId).not.toBe(ordinary.draftId);
  await userEvent.click(page.getByRole("combobox", { name: /^Branch: / }).first());
  await userEvent.fill(page.getByPlaceholder("Search refs..."), pullRequest.url);
  await userEvent.click(page.getByRole("option", { name: /^Checkout pull request/ }));
  const dialog = page.getByRole("dialog", { name: /^Checkout pull request/ });
  await dialog.getByRole("button", { name: "Worktree" }).click();
  await vi.waitFor(() => expect(checkouts).toHaveLength(1));

  late.resolve();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(app.router.state.location.pathname).toBe(`/draft/${draftId}`);
  expect(draftOf(ordinary.draftId).worktreePath).toBeNull();
  await text("in the group");
  await send.click();
  await vi.waitFor(() => expect(launches.sent).toHaveLength(1));
  expect(launches.sent[0]).toContain("/worktrees/pull-request: in the group");
});

it("a message that waits for its image stays here once the user starts without a project", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-before-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "before-scratch" }],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () => Effect.never);
  using launches = recordLaunches();
  await using app = await openApp("/");
  const { draftId } = (await act(() =>
    createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId }),
  ))!;
  await text("needs no project");
  await holdImage(draftId);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("button", { name: "Sending when ready" })).toBeVisible();
  await page
    .getByRole("button", { name: /without a project/i })
    .first()
    .click();
  await finishImage(draftId);
  await sentOrKept(launches.sent);
  expect(launches.sent).toEqual([]);
  await expect.element(editor).toHaveTextContent("needs no project");
});

it("a message stays here once another folder set or base is chosen while it waits", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-other-parts");
  using _environment = installFakeEnvironment([], {
    settings: { defaultThreadEnvMode: "worktree" },
    extraProjects: [{ id: projectId, title: "other-parts" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  const unapproved = { kind: "create", command: "./setup.sh", approved: false } as const;
  let answerCommands: (commands: ReadonlyArray<typeof unapproved>) => void = () => {};
  let reads = 0;
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () => {
    reads += 1;
    const { promise, resolve } = Promise.withResolvers<ReadonlyArray<typeof unapproved>>();
    answerCommands = resolve;
    return Effect.promise(() => promise).pipe(Effect.map((commands) => ({ commands })));
  });
  using launches = recordLaunches();
  await using app = await openApp("/");
  const { draftId } = (await act(() =>
    createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId }),
  ))!;
  const store = useComposerDraftStore.getState();
  await act(() => store.setDraftThreadContext(draftId, { branch: "main" }));
  await text("with other parts");
  for (const change of [
    { worktreeRepositories: ["one"] },
    { branch: "develop" },
    { worktreeRepositories: ["one", "two"] },
  ]) {
    const before = reads;
    await userEvent.click(editor);
    await userEvent.keyboard(background);
    await vi.waitFor(() => expect(reads).toBe(before + 1));
    await act(() => store.setDraftThreadContext(draftId, change));
    // The commands of the destination that the draft left are neither awaited nor asked about.
    await expect.element(changed).toBeVisible();
    await act(async () => answerCommands([unapproved]));
    expect(page.getByText(unapproved.command).query()).toBeNull();
    expect(launches.sent).toEqual([]);
    await expect.element(editor).toHaveTextContent("with other parts");
  }
});

it("a send to several models stays here once its base changes during the uploads", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-several-models");
  using _environment = installFakeEnvironment([], {
    settings: { defaultThreadEnvMode: "worktree" },
    extraProjects: [{ id: projectId, title: "several-models" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const upload = Promise.withResolvers<void>();
  let uploads = 0;
  using _uploads = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () => {
    uploads += 1;
    return Effect.promise(() => upload.promise).pipe(
      Effect.as({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
    );
  });
  using _verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  using _status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  using _xhr = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  using launches = recordLaunches();
  await using app = await openApp("/");
  const { draftId, threadId } = (await act(() =>
    createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId }),
  ))!;
  const { environment } = readEnvironment(ENVIRONMENT_ID)!.serverConfig!;
  const capabilities = { ...environment.capabilities, requiredWorktreeBootstrap: true as const };
  await act(() => publishFakeServerConfig({ environment: { ...environment, capabilities } }));
  const store = useComposerDraftStore.getState();
  await text("ask both");
  await act(() => {
    store.setDraftThreadContext(draftId, { branch: "main" });
    appAtomRegistry.set(
      draftFanoutSelectionsAtom(scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, threadId))),
      ["gpt-5.4", "gpt-5.5"].map((model) => ({
        instanceId: ProviderInstanceId.make("codex"),
        model,
      })),
    );
    store.addImages(draftId, [
      {
        type: "image",
        id: "several-models-shot",
        name: image.name,
        mimeType: "image/png",
        sizeBytes: image.size,
        previewUrl: URL.createObjectURL(image),
        file: image,
      },
    ]);
  });
  await userEvent.click(editor);
  await userEvent.keyboard(background);
  await vi.waitFor(() => expect(uploads).toBeGreaterThan(0));
  await act(() => store.setDraftThreadContext(draftId, { branch: "develop" }));
  upload.resolve();
  await sentOrKept(launches.sent);
  expect(launches.sent).toEqual([]);
  await expect.element(editor).toHaveTextContent("ask both");
});

it("a held message stays here when the user picks a worktree or a mode, also before Git answers", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-branch-pick");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "branch-pick" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  const confirmed = Promise.withResolvers<void>();
  const ref = { current: false, isDefault: false };
  using _refs = answerRpc(WS_METHODS.vcsListRefs, (input: { readonly limit?: number }) =>
    Effect.promise(async () => {
      if (input.limit === 1) await confirmed.promise;
      return {
        refs: [
          { ...ref, name: "main", current: true, isDefault: true, worktreePath: null },
          { ...ref, name: "feature", worktreePath: "/worktrees/feature" },
        ],
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: null,
        totalCount: 2,
      };
    }),
  );
  using launches = recordLaunches();
  await using app = await openApp("/");
  const { draftId } = (await act(() =>
    createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId }),
  ))!;
  const held = page.getByRole("button", { name: "Sending when ready" });
  await text("in the picked place");
  for (const pick of ["worktree", "mode"] as const) {
    await holdImage(draftId);
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await expect.element(held).toBeVisible();
    if (pick === "worktree") {
      await userEvent.click(page.getByRole("combobox", { name: /^Branch: / }).first());
      await userEvent.click(page.getByRole("option", { name: /^feature/ }));
    } else {
      await userEvent.click(page.getByRole("combobox", { name: "Workspace" }).first());
      await userEvent.click(page.getByRole("option", { name: /^New worktree/ }));
    }
    await finishImage(draftId);
    await sentOrKept(launches.sent);
    expect(launches.sent).toEqual([]);
    await expect.element(editor).toHaveTextContent("in the picked place");
    confirmed.resolve();
    if (pick === "worktree") {
      await vi.waitFor(() => expect(draftOf(draftId).worktreePath).toBe("/worktrees/feature"));
      await page.getByRole("button", { name: "Dismiss notification" }).first().click();
      await expect.element(changed).not.toBeInTheDocument();
    }
  }
});

it("a restored send to several models leaves out the one that worked, also on another machine", async () => {
  await using _start = await startTest();
  const repositoryIdentity = {
    canonicalKey: "github.com/render/restored-models",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/render/restored-models",
    },
  };
  const projectId = ProjectId.make("project-restored-models");
  using _environment = installFakeEnvironment([], {
    settings: { defaultThreadEnvMode: "worktree" },
    extraProjects: [{ id: projectId, title: "restored-models", repositoryIdentity }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const refused = Promise.withResolvers<void>();
  const started: string[] = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: OrchestrationV2ThreadLaunchInput, environmentId) => {
      const { model } = input.modelSelection!;
      started.push(`${environmentId} ${model}`);
      return model === "gpt-5.4"
        ? Effect.succeed({ threadId: input.threadId, resumed: false })
        : Effect.promise(() => refused.promise).pipe(Effect.andThen(Effect.die("Refused")));
    },
  );
  await using app = await openApp("/");
  await using other = await pairMachine("environment-restored-models");
  const { draftId, threadId } = (await act(() =>
    createNewThreadHandler(app.router)(
      { environmentId: ENVIRONMENT_ID, projectId },
      { environmentSelection: "manual" },
    ),
  ))!;
  const { environment } = readEnvironment(ENVIRONMENT_ID)!.serverConfig!;
  const capabilities = { ...environment.capabilities, requiredWorktreeBootstrap: true as const };
  await act(() => publishFakeServerConfig({ environment: { ...environment, capabilities } }));
  const selectionsOn = (environmentId: EnvironmentId) =>
    draftFanoutSelectionsAtom(scopedThreadKey(scopeThreadRef(environmentId, threadId)));
  await text("ask both again");
  await act(() => {
    useComposerDraftStore.getState().setDraftThreadContext(draftId, { branch: "main" });
    appAtomRegistry.set(
      selectionsOn(ENVIRONMENT_ID),
      ["gpt-5.4", "gpt-5.5"].map((model) => ({
        instanceId: ProviderInstanceId.make("codex"),
        model,
      })),
    );
  });
  await userEvent.click(editor);
  await userEvent.keyboard(background);
  await vi.waitFor(() => expect(started).toHaveLength(2));
  await expect.element(editor).toHaveTextContent("");
  await userEvent.click(page.getByRole("combobox", { name: "Run on" }));
  await userEvent.click(page.getByRole("option", { name: "Render scenarios" }).nth(1));
  await vi.waitFor(() => expect(draftOf(draftId).environmentId).toBe(other.environmentId));
  refused.resolve();
  await userEvent.click(page.getByRole("button", { name: "Restore prompt" }));
  await expect.element(editor).toHaveTextContent("ask both again");
  expect(appAtomRegistry.get(selectionsOn(other.environmentId))?.map(({ model }) => model)).toEqual(
    ["gpt-5.5"],
  );
});

it("a held message leaves when the checkout dialog is only looked at, and stays once it is submitted", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-dialog-look");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "dialog-look" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  const pullRequest = {
    number: 1,
    title: "pr-1",
    url: "https://github.com/owner/repo/pull/1",
    baseBranch: "main",
    headBranch: "pr-1",
    state: "open",
  };
  using _resolve = answerRpc(WS_METHODS.gitResolvePullRequest, () =>
    Effect.succeed({ pullRequest }),
  );
  using _status = answerRpc(WS_METHODS.vcsRefreshStatus, () => Effect.die("No status here"));
  using _branch = answerRpc(WS_METHODS.vcsRefreshBranch, () => Effect.die("No branch here"));
  using _checkout = answerRpc(WS_METHODS.gitPreparePullRequestThread, () =>
    Effect.die("No checkout here"),
  );
  using launches = recordLaunches();
  await using app = await openApp("/");
  const project = { environmentId: ENVIRONMENT_ID, projectId };
  const dialog = page.getByRole("dialog", { name: /^Checkout pull request/ });
  const sendAndOpenDialog = async (message: string) => {
    const { draftId } = (await act(() => createNewThreadHandler(app.router)(project)))!;
    await expect.element(editor).toHaveTextContent("");
    await text(message);
    await holdImage(draftId);
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Sending when ready" })).toBeVisible();
    await userEvent.click(page.getByRole("combobox", { name: /^Branch: / }).first());
    await userEvent.fill(page.getByPlaceholder("Search refs..."), pullRequest.url);
    await userEvent.click(page.getByRole("option", { name: /^Checkout pull request/ }));
    await expect.element(dialog).toBeVisible();
    return draftId;
  };

  const submitted = await sendAndOpenDialog("checked out");
  await dialog.getByRole("button", { name: "Worktree" }).click();
  await finishImage(submitted);
  await sentOrKept(launches.sent);
  expect(launches.sent).toEqual([]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(editor).toHaveTextContent("checked out");

  const looked = await sendAndOpenDialog("only looked");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await finishImage(looked);
  await vi.waitFor(() =>
    expect(launches.sent).toEqual([`${ENVIRONMENT_ID} ${projectId} root: only looked`]),
  );
});

it("adding a project to a machine ends the held message of a draft that moves along, and no other", async () => {
  await using _start = await startTest();
  const identity = (name: string) => ({
    canonicalKey: `github.com/render/${name}`,
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: `https://github.com/render/${name}`,
    },
  });
  const [own, foreign] = ["add-own", "add-foreign"].map((title) => ({
    id: ProjectId.make(`project-${title}`),
    title,
    repositoryIdentity: identity(title),
  }));
  using _environment = installFakeEnvironment([], { extraProjects: [own!, foreign!] });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  // One clone starts at a time, so each step ends its own.
  let endClone: (succeeds: boolean) => void = () => {};
  const clones: string[] = [];
  using _clone = answerRpc(
    WS_METHODS.projectCloneStart,
    (input: { readonly projectId: string; readonly remoteUrl: string }) => {
      clones.push(input.projectId);
      const { promise, resolve } = Promise.withResolvers<boolean>();
      endClone = resolve;
      const { remoteUrl } = input;
      const cloned = { projectId: own!.id, cwd: "/checkout", remoteUrl, repository: null };
      return Effect.promise(() => promise).pipe(
        Effect.flatMap((succeeds) => (succeeds ? Effect.succeed(cloned) : Effect.die("No clone"))),
      );
    },
  );
  using launches = recordLaunches();
  await using app = await openApp("/");
  // The machines keep their projects apart, so the other one can still get this project.
  __setClientSettingsForTests({ ...getClientSettings(), sidebarProjectGroupingMode: "separate" });
  await using other = await pairMachine("environment-add-project");
  const target = { targetEnvironmentId: other.environmentId };
  const held = page.getByRole("button", { name: "Sending when ready" });
  for (const [projectId, onReady, leaves] of [
    [foreign!.id, () => {}, true],
    [own!.id, () => {}, true],
    [own!.id, undefined, false],
  ] as const) {
    const message = `${projectId} ${onReady ? "handoff" : "move"}`;
    const { draftId } = (await act(() =>
      createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId: own!.id }),
    ))!;
    await expect.element(editor).toHaveTextContent("");
    await text(message);
    await holdImage(draftId);
    await userEvent.keyboard("{Enter}");
    await expect.element(held).toBeVisible();
    const started = clones.length;
    await act(() =>
      openAddProjectToMachine({
        projectRef: { environmentId: ENVIRONMENT_ID, projectId },
        ...target,
        ...(onReady ? { onReady } : {}),
      }),
    );
    await page.getByRole("textbox", { name: /^Folder on/ }).fill("/checkout");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(clones.length).toBeGreaterThan(started));
    await finishImage(draftId);
    if (leaves) {
      await vi.waitFor(() => expect(launches.sent.at(-1)).toContain(message));
    } else {
      await sentOrKept(launches.sent.filter((sent) => sent.includes(message)));
      expect(launches.sent.filter((sent) => sent.includes(message))).toEqual([]);
    }
    const folder = page.getByRole("textbox", { name: /^Folder on/ });
    if (leaves) {
      await act(async () => endClone(false));
      await userEvent.keyboard("{Escape}");
    } else {
      // The models that were selected for the draft go with it.
      const { threadId } = draftOf(draftId);
      const selectionsOn = (environmentId: EnvironmentId) =>
        draftFanoutSelectionsAtom(scopedThreadKey(scopeThreadRef(environmentId, threadId)));
      const selections = ["gpt-5.4", "gpt-5.5"].map((model) => ({
        instanceId: ProviderInstanceId.make("codex"),
        model,
      }));
      await act(() => appAtomRegistry.set(selectionsOn(ENVIRONMENT_ID), selections));
      await act(async () => endClone(true));
      await vi.waitFor(() => expect(draftOf(draftId).environmentId).toBe(other.environmentId));
      expect(appAtomRegistry.get(selectionsOn(other.environmentId))).toEqual(selections);
    }
    await expect.element(folder).not.toBeInTheDocument();
  }
  // Several drafts in a row: 9 to 14 s in CI.
}, 30_000);

it("a picked worktree survives a checkout dialog that is only looked at, and ends with a submitted one", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-slow-pick");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "slow-pick" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  let confirm: () => void = () => {};
  const ref = { current: false, isDefault: false };
  using _refs = answerRpc(WS_METHODS.vcsListRefs, (input: { readonly limit?: number }) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    if (input.limit === 1) confirm = resolve;
    else resolve();
    return Effect.promise(() => promise).pipe(
      Effect.as({
        refs: [
          { ...ref, name: "main", current: true, isDefault: true, worktreePath: null },
          { ...ref, name: "feature", worktreePath: "/worktrees/feature" },
        ],
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: null,
        totalCount: 2,
      }),
    );
  });
  const pullRequest = {
    number: 1,
    title: "pr-1",
    url: "https://github.com/owner/repo/pull/1",
    baseBranch: "main",
    headBranch: "pr-1",
    state: "open",
  };
  using _resolve = answerRpc(WS_METHODS.gitResolvePullRequest, () =>
    Effect.succeed({ pullRequest }),
  );
  using _status = answerRpc(WS_METHODS.vcsRefreshStatus, () => Effect.die("No status here"));
  using _branch = answerRpc(WS_METHODS.vcsRefreshBranch, () => Effect.die("No branch here"));
  const prepared = vi.fn();
  using _checkout = answerRpc(WS_METHODS.gitPreparePullRequestThread, () => {
    prepared();
    return Effect.die("No checkout here");
  });
  await using app = await openApp("/");
  const newThread = createNewThreadHandler(app.router);
  const dialog = page.getByRole("dialog", { name: /^Checkout pull request/ });
  const branches = page.getByRole("combobox", { name: /^Branch: / }).first();
  for (const submits of [true, false]) {
    const { draftId } = (await act(() => newThread({ environmentId: ENVIRONMENT_ID, projectId })))!;
    await userEvent.click(branches);
    await userEvent.click(page.getByRole("option", { name: /^feature/ }));
    await userEvent.click(branches);
    await userEvent.fill(page.getByPlaceholder("Search refs..."), pullRequest.url);
    await userEvent.click(page.getByRole("option", { name: /^Checkout pull request/ }));
    if (submits) {
      await dialog.getByRole("button", { name: "Worktree" }).click();
      await vi.waitFor(() => expect(prepared).toHaveBeenCalled());
    }
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await act(async () => confirm());
    if (submits) expect(draftOf(draftId).worktreePath).toBeNull();
    else await vi.waitFor(() => expect(draftOf(draftId).worktreePath).toBe("/worktrees/feature"));
  }
});

it("a folder picked in Ubuntu counts for Ubuntu, and not for the Windows that shows it", async () => {
  await using _start = await startTest();
  const projectId = ProjectId.make("project-from-windows");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: projectId, title: "from-windows" }],
  });
  using _files = answerRpc(WS_METHODS.projectsReadFile, () => Effect.succeed(noFile));
  using _refs = answerRefs();
  const added: string[] = [];
  using _add = answerRpc(WS_METHODS.projectsMutate, (_input: never, environmentId) => {
    added.push(environmentId);
    return Effect.die("No project here");
  });
  await using app = await openApp("/");
  await using ubuntu = await pairMachine("environment-ubuntu", "local:wsl:Ubuntu");
  // A saved key keeps its draft on its machine, so only a project there takes the draft along.
  const key = pastedSecretReference("TOKEN", `/home/me/secrets/files/${"a".repeat(32)}`);
  for (const [environmentId, moves] of [
    [ENVIRONMENT_ID, false],
    [ubuntu.environmentId, true],
  ] as const) {
    const { draftId } = (await act(() =>
      createNewThreadHandler(app.router)(
        { environmentId, projectId },
        { environmentSelection: "manual" },
      ),
    ))!;
    await act(() => useComposerDraftStore.getState().setPrompt(draftId, `use ${key}`));
    const left = vi.fn();
    const stopWatching = watchDeparture(draftId, left);
    await act(() => openCommandPalette({ open: "add-project", draftId }));
    await userEvent.click(page.getByRole("option", { name: /This device/ }));
    // Only for the picker: the app would expect the whole bridge.
    using _bridge = stubGlobal("desktopBridge", {
      getWslState: async () => null,
      getLocalEnvironmentBootstraps: () => [],
      pickFolder: async () => "\\\\wsl.localhost\\Ubuntu\\home\\me\\app",
    });
    await userEvent.fill(page.getByRole("dialog").getByRole("combobox"), "/workspace/");
    await userEvent.click(page.getByRole("button", { name: /^Open in/ }));
    await vi.waitFor(() => expect(added.splice(0)).toEqual([ubuntu.environmentId]));
    expect(left).toHaveBeenCalledTimes(moves ? 1 : 0);
    stopWatching();
    await userEvent.keyboard("{Escape}");
  }
});
