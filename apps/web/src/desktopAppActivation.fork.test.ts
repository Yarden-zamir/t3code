import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  handleDesktopAppActivationRequest,
  type DesktopAppActivationDependencies,
} from "./desktopAppActivation";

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

  it("opens nothing for a command that gave up, also when its project arrives late", async () => {
    vi.useFakeTimers({ now: 0 });
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    const created = Promise.withResolvers<ProjectId>();
    let project: ReturnType<DesktopAppActivationDependencies["findProject"]> = null;
    const deps = {
      ...dependencies(),
      findProject: () => project,
      createProject: vi.fn(() => created.promise),
    };
    const late = handleDesktopAppActivationRequest({ ...request, expiresAt: 15_000 }, deps);
    vi.setSystemTime(20_000);
    project = { id: existingProjectId, environmentId, workspaceRoot: request.workspaceRoot };
    created.resolve(existingProjectId);
    expect(await late).toMatchObject({ ok: false });
    expect(deps.openThread).not.toHaveBeenCalled();

    // The second try opens, once. One that waited in the queue past its time does nothing at all.
    const checkout = { worktreePath: "/workspace/second", branch: null };
    await handleDesktopAppActivationRequest({ ...request, checkout, expiresAt: 30_000 }, deps);
    project = null;
    await handleDesktopAppActivationRequest({ ...request, expiresAt: 19_000 }, deps);
    expect(deps.openThread).toHaveBeenCalledExactlyOnceWith(
      { environmentId, projectId: existingProjectId },
      checkout,
    );
    expect(deps.createProject).toHaveBeenCalledOnce();
  });
});
