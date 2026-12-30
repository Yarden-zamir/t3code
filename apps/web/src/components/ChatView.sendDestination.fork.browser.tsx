import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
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
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { answerRpc, ENVIRONMENT_ID, installFakeEnvironment } from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act } from "../../test/render";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "./chat/preparingComposerImages";
import { prepareDraftCheckout } from "./pullRequest/usePullRequestActions";

const editor = page.getByTestId("composer-editor");
const send = page.getByRole("button", { name: "Submit message" });
const changed = page.getByText(/^Draft changed while preparing/).first();
/** Waits until the message left, or stayed with a notice that says why. */
const sentOrKept = (sent: ReadonlyArray<string>) =>
  vi.waitFor(() => expect(sent.length > 0 || changed.query() !== null).toBe(true));
const text = (value: string) => userEvent.click(editor).then(() => userEvent.keyboard(value));

async function wideWindow() {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1400, 900);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

/** Every message that left, as `machine project folder: text`. */
function recordLaunches() {
  const sent: string[] = [];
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
      return Effect.never;
    },
  );
  return { sent, [Symbol.dispose]: () => answer[Symbol.dispose]() };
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
async function pairMachine(id: string) {
  const environmentId = EnvironmentId.make(id);
  const connectionId = `bearer:${id}`;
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
  await using _window = await wideWindow();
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
  ] as const) {
    const { draftId } = (await act(() => newThread(project, { environmentSelection: "manual" })))!;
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
  expect(launches.sent).toHaveLength(2);
});

it("a message that waits for its image stays here once the user picks another machine", async () => {
  await using _window = await wideWindow();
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
  holdImage(draftId);
  await userEvent.keyboard("{Enter}");
  const held = page.getByRole("button", { name: "Sending when ready" });
  await expect.element(held).toBeVisible();
  await userEvent.click(page.getByRole("combobox", { name: "Run on" }));
  // The fake gives both machines one name. The first is this one.
  await userEvent.click(page.getByRole("option", { name: "Render scenarios" }).nth(1));
  // The image is ready first, while the picked machine still loads.
  finishImage(draftId);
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

it("a message that waits for the workspace approval stays here once its draft moves", async () => {
  await using _window = await wideWindow();
  const from = ProjectId.make("project-approval-from");
  const to = ProjectId.make("project-approval-to");
  using _environment = installFakeEnvironment([], {
    settings: { defaultThreadEnvMode: "worktree" },
    extraProjects: [
      { id: from, title: "origin" },
      { id: to, title: "docs" },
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
  await userEvent.click(page.getByRole("combobox", { name: "origin" }));
  await userEvent.click(page.getByRole("option", { name: /docs$/ }));
  await expect.element(page.getByRole("combobox", { name: "docs" })).toBeVisible();
  read.resolve();
  await sentOrKept(launches.sent);
  expect(launches.sent).toEqual([]);
  await expect.element(editor).toHaveTextContent("start in docs");

  await send.click();
  await vi.waitFor(() => expect(launches.sent).toHaveLength(1));
  expect(launches.sent[0]).toMatch(`${ENVIRONMENT_ID} ${to} `);
});
