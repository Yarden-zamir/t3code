import { describe, expect, it } from "vite-plus/test";

import { findActivationProject } from "./forkDesktopAppActivation";

const feature = { worktreePath: "/repo/feature", branch: "feature" };
const request = {
  version: 1,
  requestId: "request-1",
  type: "open-workspace",
  platform: "darwin",
  workspaceRoot: "/repo/main",
  checkout: feature,
  repository: {
    openedPaths: ["/repo/feature/src", "/repo/feature"],
    openedCheckout: feature,
    checkouts: ["/repo/old", "/repo/main", "/repo/feature"],
  },
} as const;
const find = (...roots: string[]) =>
  findActivationProject(request, (root) => (roots.includes(root) ? root : null));

describe("findActivationProject", () => {
  it("uses a project at any checkout of the repository, the chosen root first", () => {
    expect(find("/repo/main", "/repo/old")).toEqual({ project: "/repo/main", checkout: feature });
    expect(find("/repo/old")).toEqual({ project: "/repo/old", checkout: feature });
  });

  it("opens a project at the path itself without a checkout", () => {
    expect(find("/repo/main", "/repo/feature")).toEqual({
      project: "/repo/feature",
      checkout: null,
    });
    expect(find("/repo/feature/src")).toEqual({ project: "/repo/feature/src", checkout: null });
  });

  it("finds a project for a folder beside the checkouts, without a checkout of its own", () => {
    const { checkout: _checkout, ...beside } = request;
    const { openedCheckout: _opened, ...repository } = request.repository;
    const project = findActivationProject({ ...beside, repository }, (root) =>
      root === "/repo/old" ? root : null,
    );
    expect(project).toEqual({ project: "/repo/old", checkout: null });
  });

  it("asks for a project at the chosen root when there is none", () => {
    expect(find()).toEqual({ project: null, checkout: feature });
    const { repository: _repository, checkout: _checkout, ...folder } = request;
    expect(findActivationProject(folder, () => null)).toEqual({ project: null, checkout: null });
  });
});
