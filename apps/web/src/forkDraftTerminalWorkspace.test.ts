import { describe, expect, it } from "vite-plus/test";

import { resolveDraftTerminalWorkspace } from "./forkDraftTerminalWorkspace";

const local = {
  envMode: "local",
  worktreePath: null,
  branch: "main",
  startFromOrigin: false,
} as const;
const git = { isGitRepo: true, tracksGitRepositories: false, plainProjectBaseBranch: "" };
const plain = { ...git, isGitRepo: false };

describe("resolveDraftTerminalWorkspace", () => {
  it("runs a local draft in the project root on its branch", () => {
    expect(resolveDraftTerminalWorkspace({ ...local }, git)).toEqual({
      kind: "folder",
      worktreePath: null,
      branch: "main",
    });
  });

  it("runs a draft that points at an existing worktree in that worktree", () => {
    // The branch picker and Previous worktree both store an existing worktree with envMode
    // "worktree".
    const draft = {
      ...local,
      envMode: "worktree",
      worktreePath: "/worktrees/repo/feature",
      branch: "feature",
    } as const;
    expect(resolveDraftTerminalWorkspace(draft, git)).toEqual({
      kind: "folder",
      worktreePath: "/worktrees/repo/feature",
      branch: "feature",
    });
  });

  it("asks for a new worktree from the base branch of a New worktree draft", () => {
    const draft = { ...local, envMode: "worktree", startFromOrigin: true } as const;
    expect(resolveDraftTerminalWorkspace(draft, git)).toEqual({
      kind: "new-worktree",
      baseBranch: "main",
      startFromOrigin: true,
    });
  });

  it("runs a New worktree draft of a project without Git in the project root", () => {
    const draft = { ...local, envMode: "worktree", branch: null } as const;
    expect(resolveDraftTerminalWorkspace(draft, plain)).toEqual({
      kind: "folder",
      worktreePath: null,
      branch: null,
    });
  });

  it("asks for a new worktree in a project without Git that tracks repositories", () => {
    const draft = { ...local, envMode: "worktree", branch: null } as const;
    const tracks = { ...plain, tracksGitRepositories: true };
    expect(resolveDraftTerminalWorkspace(draft, tracks)).toEqual({
      kind: "new-worktree",
      baseBranch: "HEAD",
      startFromOrigin: false,
    });
    expect(
      resolveDraftTerminalWorkspace(draft, { ...tracks, plainProjectBaseBranch: "release" }),
    ).toMatchObject({ kind: "new-worktree", baseBranch: "release" });
    expect(resolveDraftTerminalWorkspace(local, tracks)).toMatchObject({ kind: "folder" });
  });
});
