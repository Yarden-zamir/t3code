import { expect, it } from "@effect/vitest";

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
