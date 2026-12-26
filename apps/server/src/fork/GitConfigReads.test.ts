import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitConfigReads from "./GitConfigReads.ts";
import {
  gitConfigReadFolder,
  includedConfigPaths,
  withoutBranchSections,
} from "./GitConfigReads.ts";

it("leaves out branch sections only where no remote or include can hide", () => {
  const remote = '[remote "origin"]\n\turl = https://github.com/a/b.git';
  expect(withoutBranchSections(`[branch "a]b"]\n\tremote = origin\n${remote}`)).toBe(remote);
  for (const config of [
    `[branch "x"][remote "y"]\n\turl = z`,
    `[core]\n\teditor = a \\\n[branch "x"]\n\tpager = b`,
  ]) {
    expect(withoutBranchSections(config)).toBe(config);
  }
});

it("reads include paths, and gives up on a config it cannot follow", () => {
  expect(
    includedConfigPaths(
      '[include]\n\tpath = ~/a.inc\n\t; note\n[user]\n\tpath = no\n[includeIf "gitdir:/w/"]\n\tpath = "/b c.inc"',
    ),
  ).toEqual(["~/a.inc", "/b c.inc"]);
  for (const config of [
    '[includeIf "onbranch:main"]\n\tpath = /a',
    "[core][include]\n\tpath = /a",
    "[include] path = /a",
    "[include]\n\tpath = /a # note",
    '[include]\n\tpath = "/a\\tb"',
  ]) {
    expect(includedConfigPaths(config)).toBeUndefined();
  }
});

it("keeps only commands whose answer is in the compared files", () => {
  const folderOf = (args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
    gitConfigReadFolder({ command: "git", args, cwd: "/repo", env });
  expect(folderOf(["remote", "-v"])).toBe("/repo");
  expect(folderOf(["-C", "/other", "remote", "-v"])).toBe("/other");
  expect(folderOf(["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"])).toBe("/repo");
  expect(folderOf(["config", "-z", "--get-all", "remote.origin.url"])).toBe("/repo");
  for (const args of [
    ["remote", "add", "x", "y"],
    ["config", "remote.origin.url", "value"],
    ["config", "--get-regexp", "^(branch\\..*\\.remote|remote\\..*\\.url)$"],
    ["config", "-z", "--get-all", "branch.main.remote"],
    ["-C", "/repo", "--git-dir=.", "remote", "-v"],
  ]) {
    expect(folderOf(args)).toBeUndefined();
  }
  expect(folderOf(["remote"], { GIT_DIR: "/elsewhere" })).toBeUndefined();
});

it.layer(NodeServices.layer)("VcsProcess", (it) => {
  it.effect("asks Git for a repository's remotes again as soon as they change", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-config-reads-test-" });
      const env = { GIT_CONFIG_GLOBAL: path.join(cwd, "none"), GIT_CONFIG_NOSYSTEM: "1" };
      const runner = yield* ProcessRunner.ProcessRunner;
      let remoteReads = 0;
      const vcs = yield* GitConfigReads.keepRun(VcsProcess.make).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, {
          run: (input) =>
            Effect.suspend(() => {
              if (input.args.join(" ") === "remote -v") remoteReads++;
              return runner.run(input);
            }),
        }),
      );
      const git = (...args: ReadonlyArray<string>) =>
        vcs
          .run({ operation: "test", command: "git", args, cwd, env })
          .pipe(Effect.map((output) => output.stdout));

      yield* git("init");
      expect(yield* git("remote", "-v")).toBe("");
      yield* git("remote", "add", "origin", "https://github.com/owner/one.git");
      expect(yield* git("remote", "-v")).toContain("owner/one.git (fetch)");
      expect(yield* git("remote", "-v")).toContain("owner/one.git (fetch)");
      expect(remoteReads).toBe(2);
      // Same length and most likely the same clock tick: only the content differs.
      yield* git("remote", "set-url", "origin", "https://github.com/owner/two.git");
      expect(yield* git("remote", "-v")).toContain("owner/two.git (fetch)");
      yield* git("config", "url.https://mirror.example/.insteadOf", "https://github.com/");
      expect(yield* git("remote", "-v")).toContain("https://mirror.example/owner/two.git");

      const marked = {
        operation: "test",
        command: "git",
        args: ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"],
        cwd,
        env,
      };
      expect((yield* vcs.run({ ...marked, allowNonZeroExit: true })).exitCode).toBe(1);
      expect((yield* Effect.flip(vcs.run(marked)))._tag).toBe("VcsProcessExitError");
    }).pipe(Effect.provide(ProcessRunner.layer)),
  );
});
