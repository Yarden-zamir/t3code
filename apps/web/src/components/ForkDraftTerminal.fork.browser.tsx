import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkPrepareDraftWorktreeInput } from "@t3tools/contracts/forkTerminalThreads";
import type { VcsStatusStreamEvent } from "@t3tools/contracts/git";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { WorkspaceListFoldersResult } from "@t3tools/contracts/workspaceFolders";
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
  installFakeEnvironment,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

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
  using _status = answerRpc(WS_METHODS.subscribeVcsStatus, () =>
    Stream.concat(Stream.make(NO_GIT), Stream.never),
  );
  const folders = Deferred.makeUnsafe<WorkspaceListFoldersResult>();
  using _folders = answerRpc(WS_METHODS.workspaceListFolders, () => Deferred.await(folders));
  const shells: Array<unknown> = [];
  using _attach = answerRpc(WS_METHODS.terminalAttach, (input: unknown) => {
    shells.push(input);
    return Stream.never;
  });
  const prepared: Array<ForkPrepareDraftWorktreeInput> = [];
  using _prepare = answerRpc(
    WS_METHODS.vcsPrepareDraftWorktree,
    (input: ForkPrepareDraftWorktreeInput) => {
      prepared.push(input);
      return Effect.never;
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
  await Effect.runPromise(
    Deferred.succeed(folders, {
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
  expect(shells).toEqual([]);
});
