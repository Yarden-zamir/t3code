import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopAppActivationResponse } from "@t3tools/contracts/desktopAppActivation";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  handleDesktopAppActivationRequest,
  type DesktopAppActivationDependencies,
} from "./desktopAppActivation";
import { createActivationQueue } from "./forkActivationQueue";
import { openWorkspaceUntilCancelled } from "./forkOpenWorkspace";

const environmentId = EnvironmentId.make("primary");
const existingProjectId = ProjectId.make("project-existing");
const threadId = ThreadId.make("thread-1");
const request = {
  version: 1,
  requestId: "request-1",
  type: "open-workspace",
  workspaceRoot: "/workspace/project",
  platform: "linux",
} as const;

function dependencies(): DesktopAppActivationDependencies {
  return {
    getTarget: () => ({ environmentId, platform: "linux" }),
    findProject: () => ({
      id: existingProjectId,
      environmentId,
      workspaceRoot: request.workspaceRoot,
    }),
    createProject: vi.fn(async () => ProjectId.make("project-created")),
    waitForProject: vi.fn(async () => undefined),
    openThread: vi.fn(async () => ({ threadId })),
  };
}

describe("desktop app activation", () => {
  it("opens the thread in the requested checkout", async () => {
    const deps = dependencies();
    const checkout = { worktreePath: "/workspace/feature", branch: "feat/feature" };

    await handleDesktopAppActivationRequest({ ...request, checkout }, deps);

    expect(deps.openThread).toHaveBeenCalledWith(
      { environmentId, projectId: existingProjectId },
      checkout,
    );
  });

  it("names the folder that it opened, so that the command can tell the truth", async () => {
    const checkout = { worktreePath: "/workspace/feature", branch: "feat/feature" };

    expect(
      await handleDesktopAppActivationRequest({ ...request, checkout }, dependencies()),
    ).toEqual(expect.objectContaining({ ok: true, openedPath: checkout.worktreePath }));
    expect(await handleDesktopAppActivationRequest(request, dependencies())).toEqual(
      expect.objectContaining({ ok: true, openedPath: request.workspaceRoot }),
    );
  });

  it("opens nothing after the deadline of the command, also before the cancel arrives", async () => {
    vi.useFakeTimers({ now: 0 });
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    const created = Promise.withResolvers<ProjectId>();
    const deps = {
      ...dependencies(),
      findProject: () => null,
      createProject: vi.fn(() => created.promise),
    };
    const late = { ...request, expiresAt: 15_000 };
    const opening = openWorkspaceUntilCancelled(late, undefined, deps);
    vi.setSystemTime(15_000);
    created.resolve(existingProjectId);
    expect(await opening).toMatchObject({
      ok: false,
      code: "request-timeout",
      message: expect.stringContaining("may already be in the list"),
    });
    expect(deps.openThread).not.toHaveBeenCalled();
    expect(
      await openWorkspaceUntilCancelled(
        { ...late, workspaceRoot: "/workspace/other" },
        undefined,
        deps,
      ),
    ).toMatchObject({ ok: false });
    expect(deps.createProject).toHaveBeenCalledOnce();
  });

  it("ignores a message kind that it does not know", async () => {
    const open = vi.fn();
    const queue = createActivationQueue({ open, complete: async () => {} });
    queue.receive({ type: "later-kind", requestId: "request-1" } as never);
    await Promise.resolve();
    expect(open).not.toHaveBeenCalled();
  });

  it("frees the queue for a command that gave up, and opens nothing for it later", async () => {
    const created = Promise.withResolvers<ProjectId>();
    const known = { id: ProjectId.make("known"), environmentId, workspaceRoot: "/workspace/known" };
    const deps = {
      ...dependencies(),
      findProject: (_: EnvironmentId, root: string) =>
        root === known.workspaceRoot ? known : null,
      createProject: vi.fn(() => created.promise),
    };
    const complete = vi.fn(async (_: DesktopAppActivationResponse) => {});
    const queue = createActivationQueue({
      open: (next, signal) => openWorkspaceUntilCancelled(next, signal, deps),
      complete,
    });
    queue.receive({ ...request, requestId: "slow" });
    queue.receive({ ...request, requestId: "waiting" });
    queue.receive({ ...request, requestId: "known", workspaceRoot: known.workspaceRoot });
    await vi.waitFor(() => expect(deps.createProject).toHaveBeenCalledOnce());
    queue.receive({ type: "cancel", requestId: "waiting" });
    expect(complete).not.toHaveBeenCalled();

    // The next request does not wait for the project of the first one.
    queue.receive({ type: "cancel", requestId: "slow" });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce());
    expect(complete.mock.lastCall?.[0]).toMatchObject({ requestId: "known", ok: true });

    // A second try for the slow folder joins the project that is still being added.
    queue.receive({ ...request, requestId: "again" });
    created.resolve(existingProjectId);
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
    expect(deps.createProject).toHaveBeenCalledOnce();
    expect(vi.mocked(deps.openThread).mock.calls.map(([project]) => project.projectId)).toEqual([
      known.id,
      existingProjectId,
    ]);

    queue.receive({ ...request, requestId: "closing", workspaceRoot: known.workspaceRoot });
    queue.cancelAll();
    await vi.waitFor(() => expect(deps.openThread).toHaveBeenCalledTimes(2));
  });
});
