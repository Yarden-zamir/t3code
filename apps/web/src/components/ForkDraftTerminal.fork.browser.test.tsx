import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkPrepareDraftWorktreeInput,
  ForkPrepareDraftWorktreeResult,
} from "@t3tools/contracts/forkTerminalThreads";
import type { VcsStatusStreamEvent } from "@t3tools/contracts/git";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { WorkspaceListFoldersResult } from "@t3tools/contracts/workspaceFolders";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { setDraftTerminalMode } from "~/forkDraftTerminalStore";
import {
  answerRpc,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act } from "../../test/render";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the stand-in for a server of ChatView.browser.test.tsx; in that file this test leaves state behind that later tests trip over
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const NO_GIT: VcsStatusStreamEvent = {
  _tag: "snapshot",
  local: {
    isRepo: false,
    hasPrimaryRemote: false,
    isDefaultRef: false,
    refName: null,
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
  },
  remote: null,
};
const TERMINAL_PROVIDER = {
  ...CODEX_PROVIDER,
  instanceId: "terminal",
  driver: "terminal",
  models: [{ slug: "zsh", name: "zsh", isCustom: false, capabilities: null }],
};

it("a terminal draft with New worktree opens no shell in a plain folder of repositories", async () => {
  const shop = {
    id: ProjectId.make("project-shop"),
    title: "shop",
    trackedFolders: [{ path: "/workspace/shop/api" }, { path: "/workspace/shop/web" }],
  };
  using _environment = installFakeEnvironment([], {
    extraProjects: [shop],
    providers: [CODEX_PROVIDER, TERMINAL_PROVIDER],
    settings: { terminalThreads: true },
  });
  using _status = answerRpc(WS_METHODS.subscribeVcsStatus, ({ cwd }: { readonly cwd: string }) =>
    cwd === "/workspace/shop" ? Stream.concat(Stream.make(NO_GIT), Stream.never) : Stream.never,
  );
  const folders = Deferred.makeUnsafe<WorkspaceListFoldersResult>();
  using _folders = answerRpc(WS_METHODS.workspaceListFolders, () => Deferred.await(folders));
  const shells: Array<unknown> = [];
  using _attach = answerRpc(WS_METHODS.terminalAttach, (input: unknown) => {
    shells.push(input);
    return Stream.never;
  });
  const worktree = Deferred.makeUnsafe<ForkPrepareDraftWorktreeResult>();
  const prepared: Array<ForkPrepareDraftWorktreeInput> = [];
  using _prepare = answerRpc(
    WS_METHODS.vcsPrepareDraftWorktree,
    (input: ForkPrepareDraftWorktreeInput) => {
      prepared.push(input);
      return prepared.length === 1 ? Deferred.await(worktree) : Effect.never;
    },
  );
  const draftId = DraftId.make("draft-terminal-shop");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, shop.id), draftId, {
      threadId: ThreadId.make("thread-terminal-shop"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  useComposerDraftStore
    .getState()
    .setDraftThreadContext(draftId, { worktreeRepositories: ["/workspace/shop/api"] });
  setDraftTerminalMode(draftId, ENVIRONMENT_ID, true);
  await using _app = await openApp(`/draft/${draftId}`);

  // The folders of the project are not known yet.
  await expect.element(page.getByText("This terminal runs in a new worktree.")).toBeVisible();
  Deferred.doneUnsafe(
    folders,
    Effect.succeed({
      folders: ["api", "web"].map((name) => ({
        name,
        path: `/workspace/shop/${name}`,
        state: "git" as const,
        hasCommits: true,
      })),
    }),
  );
  await expect
    .element(page.getByText("Each repository starts from its default branch."))
    .toBeVisible();
  await page.getByRole("button", { name: "Create worktree" }).click();
  await vi.waitFor(() => expect(prepared).toHaveLength(1));
  expect(prepared[0]).toMatchObject({
    projectId: shop.id,
    baseRef: "HEAD",
    repositories: [{ path: "/workspace/shop/api" }],
  });

  // Another choice while the worktree is made: the late worktree is not the wanted one.
  act(() =>
    useComposerDraftStore
      .getState()
      .setDraftThreadContext(draftId, { worktreeRepositories: ["/workspace/shop/web"] }),
  );
  Deferred.doneUnsafe(
    worktree,
    Effect.succeed({ worktreePath: "/worktrees/shop", branch: "t3/late" }),
  );
  await expect.element(page.getByText(/The choices for the worktree changed/)).toBeVisible();

  // The composer reads the address of the page to tell a remount from a leave.
  const { pathname } = window.location;
  window.history.replaceState(null, "", `/draft/${draftId}`);
  using _address = {
    [Symbol.dispose]: () => window.history.replaceState(null, "", pathname),
  };
  // A second request with other choices is its own, also while the first one still runs.
  for (const [repository, count] of [
    ["api", 2],
    ["web", 3],
  ] as const) {
    act(() => {
      useComposerDraftStore.getState().setDraftThreadContext(draftId, {
        worktreeRepositories: [`/workspace/shop/${repository}`],
      });
      setDraftTerminalMode(draftId, ENVIRONMENT_ID, false);
    });
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    act(() => setDraftTerminalMode(draftId, ENVIRONMENT_ID, true));
    await page.getByRole("button", { name: "Create worktree" }).click();
    await vi.waitFor(() => expect(prepared).toHaveLength(count));
  }
  expect(prepared[2]?.repositories).toEqual([{ path: "/workspace/shop/web" }]);
  expect(useComposerDraftStore.getState().getDraftSession(draftId)?.worktreePath).toBeNull();
  expect(shells).toEqual([]);
});
