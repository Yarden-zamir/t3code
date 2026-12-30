// oxlint-disable effecttsgo/node-builtin-import -- The fixture is a real Git repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../processRunner.ts";
import { resolveOpenWorkspace } from "./forkAppWorkspace.ts";

const layer = ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer));

const temporaryFolder = Effect.acquireRelease(
  Effect.sync(() =>
    NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-app-"))),
  ),
  (folder) => Effect.sync(() => NodeFS.rmSync(folder, { recursive: true, force: true })),
);
const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

/** What opens, as `root`, or `root < checkout (branch)`, relative to the folder of the test. */
const opens = (folder: string, path: string) =>
  resolveOpenWorkspace(NodePath.join(folder, path)).pipe(
    Effect.map(({ workspaceRoot, checkout }) => {
      const name = (target: string) => NodePath.relative(folder, target);
      return checkout === undefined
        ? name(workspaceRoot)
        : `${name(workspaceRoot)} < ${name(checkout.worktreePath)} (${checkout.branch})`;
    }),
  );

it.layer(layer)("resolveOpenWorkspace", (it) => {
  it.effect("opens a worktree of a bare container in the checkout of the default branch", () =>
    Effect.gen(function* () {
      const folder = yield* temporaryFolder;
      const repo = NodePath.join(folder, "repo");
      const bare = NodePath.join(repo, ".bare");
      const inBare = (...args: string[]) => git("--git-dir", bare, ...args);
      git("init", "-q", "--bare", bare);
      const tree = inBare("hash-object", "-t", "tree", "-w", "/dev/null");
      const commit = git("--git-dir", bare, ...identity, "commit-tree", tree, "-m", "x");
      for (const branch of ["develop", "fix", "parked"]) inBare("branch", branch, commit);
      const addWorktree = (branch: string) =>
        inBare("worktree", "add", "-q", NodePath.join(repo, branch), branch);
      addWorktree("fix");
      NodeFS.mkdirSync(NodePath.join(repo, "fix/src"));
      NodeFS.writeFileSync(NodePath.join(repo, "fix/src/a.ts"), "");
      NodeFS.mkdirSync(NodePath.join(repo, "_shared"));

      // No checkout of a main branch: the worktree is the root, and `.bare` itself is no folder.
      inBare("symbolic-ref", "HEAD", "refs/heads/parked");
      expect(yield* opens(folder, "repo/fix/src")).toBe("repo/fix");
      expect(yield* opens(folder, "repo")).toBe("repo");
      const beside = yield* resolveOpenWorkspace(NodePath.join(repo, "_shared"));
      expect(beside.repository?.checkouts).toEqual([NodePath.join(repo, "fix")]);

      addWorktree("develop");
      inBare("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
      expect(yield* opens(folder, "repo/fix")).toBe("repo/develop < repo/fix (fix)");
      expect(yield* opens(folder, "repo/fix/src/a.ts")).toBe("repo/develop < repo/fix (fix)");
      expect(yield* opens(folder, "repo/develop")).toBe("repo/develop");
      expect(yield* opens(folder, "repo/_shared")).toBe("repo/develop");
      const deleted = yield* opens(folder, "repo/deleted").pipe(Effect.flip);
      expect(deleted.message).toContain(`${NodePath.join(repo, "deleted")} does not exist`);

      // A folder that nobody may enter must not become the project beside it.
      const closed = NodePath.join(repo, "closed");
      NodeFS.mkdirSync(closed, { mode: 0o600 });
      const denied = yield* opens(folder, "repo/closed").pipe(Effect.flip);
      expect(denied.message).toContain(`${closed} cannot be read`);

      // A link to a file opens where the file is.
      NodeFS.symlinkSync(NodePath.join(repo, "fix/src/a.ts"), NodePath.join(folder, "link.ts"));
      expect(yield* opens(folder, "link.ts")).toBe("repo/develop < repo/fix (fix)");

      // A locked worktree stays in the list of Git while its drive is away.
      inBare("worktree", "lock", NodePath.join(repo, "develop"));
      NodeFS.renameSync(NodePath.join(repo, "develop"), NodePath.join(folder, "away"));
      expect(yield* opens(folder, "repo/fix")).toBe("repo/fix");
      NodeFS.renameSync(NodePath.join(folder, "away"), NodePath.join(repo, "develop"));

      // The default branch of origin wins over HEAD, also when its folder is detached.
      inBare("symbolic-ref", "HEAD", "refs/heads/fix");
      git("-C", NodePath.join(repo, "develop"), "checkout", "-q", "--detach");
      expect(yield* opens(folder, "repo/fix")).toBe("repo/develop < repo/fix (fix)");
      git("-C", NodePath.join(repo, "fix"), "checkout", "-q", "--detach");
      expect(yield* opens(folder, "repo/fix")).toBe("repo/develop < repo/fix (null)");
      const { repository } = yield* resolveOpenWorkspace(NodePath.join(repo, "fix"));
      expect(repository?.checkouts.toSorted()).toEqual([
        NodePath.join(repo, "develop"),
        NodePath.join(repo, "fix"),
      ]);

      inBare("symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      inBare("symbolic-ref", "HEAD", "refs/heads/develop");
      expect(yield* opens(folder, "repo/fix")).toBe("repo/develop < repo/fix (null)");
    }).pipe(Effect.scoped),
  );

  it.effect("opens a clone and a plain folder as they are, and a worktree in its clone", () =>
    Effect.gen(function* () {
      const folder = yield* temporaryFolder;
      const clone = NodePath.join(folder, "clone");
      git("init", "-q", "-b", "main", clone);
      git("-C", clone, ...identity, "commit", "-q", "--allow-empty", "-m", "x");
      NodeFS.mkdirSync(NodePath.join(clone, "src"));
      git("-C", clone, "worktree", "add", "-q", "-b", "topic", NodePath.join(folder, "topic"));
      NodeFS.mkdirSync(NodePath.join(folder, "plain"));

      expect(yield* opens(folder, "clone")).toBe("clone");
      expect(yield* opens(folder, "clone/src")).toBe("clone/src");
      expect(yield* opens(folder, "topic")).toBe("clone < topic (topic)");
      expect(yield* opens(folder, "plain")).toBe("plain");
      // A folder that moved, with a link at its old place: Git still lists the old path.
      const listed = NodePath.join(folder, "linked");
      const physical = NodePath.join(folder, "elsewhere");
      git("-C", clone, "worktree", "add", "-q", "-b", "linked", listed);
      NodeFS.renameSync(listed, physical);
      NodeFS.symlinkSync(physical, listed);
      const { repository } = yield* resolveOpenWorkspace(physical);
      expect(repository?.openedPaths).toEqual([physical, listed]);
      expect(repository?.openedCheckout?.branch).toBe("linked");
      const { repository: sibling } = yield* resolveOpenWorkspace(NodePath.join(folder, "topic"));
      expect(sibling?.checkouts).toEqual(expect.arrayContaining([listed, physical]));
      // A worktree that moved away by hand, with a new folder at its old place.
      NodeFS.renameSync(NodePath.join(folder, "topic"), NodePath.join(folder, "moved"));
      NodeFS.mkdirSync(NodePath.join(folder, "topic"));
      const { repository: rest } = yield* resolveOpenWorkspace(NodePath.join(folder, "linked"));
      expect(rest?.checkouts).not.toContain(NodePath.join(folder, "topic"));
      expect((yield* opens(folder, "missing").pipe(Effect.flip)).message).toContain(
        "does not exist",
      );
    }).pipe(Effect.scoped),
  );
});
