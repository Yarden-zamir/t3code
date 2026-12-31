// oxlint-disable effecttsgo/node-builtin-import -- runs git in a temporary repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, assert, beforeEach, it } from "vite-plus/test";

import { changedMobileFiles, upstreamBase } from "./fork-check-mobile-upstream.ts";

let repo: string;

const git = (...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();

function write(path: string, text: string): void {
  const file = NodePath.join(repo, path);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, text);
}

function commit(message: string): void {
  git("add", "-A");
  git("commit", "-q", "-m", message);
}

const problems = (exceptions?: ReadonlyArray<{ readonly path: string }>) =>
  changedMobileFiles(repo, upstreamBase(repo), exceptions);

beforeEach(() => {
  repo = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-mobile-upstream-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.test");
  write("apps/mobile/a.ts", "1");
  write("apps/mobile/b.ts", "1");
  write("fork.ts", "1");
  commit("upstream 1");
  git("update-ref", "refs/remotes/upstream/main", "HEAD");
  write("fork.ts", "2");
  write("apps/mobile-nitro/fork.ts", "1");
  commit("fork work outside the folder");
});

afterEach(() => NodeFS.rmSync(repo, { recursive: true, force: true }));

it("names each changed, deleted and new file, also uncommitted ones", () => {
  assert.deepStrictEqual(problems(), []);
  write("apps/mobile/a.ts", "fork");
  write("apps/mobile/new.ts", "fork");
  commit("fork work in the old app");
  NodeFS.rmSync(NodePath.join(repo, "apps/mobile/b.ts"));
  write("apps/mobile/untracked.ts", "fork");
  assert.deepStrictEqual(problems(), [
    "apps/mobile/a.ts",
    "apps/mobile/b.ts",
    "apps/mobile/new.ts",
    "apps/mobile/untracked.ts",
  ]);
  assert.deepStrictEqual(problems([{ path: "apps/mobile/a.ts" }, { path: "apps/mobile/b.ts" }]), [
    "apps/mobile/new.ts",
    "apps/mobile/untracked.ts",
  ]);
});

it("passes before, during and after a merge of upstream, and still finds a fork change there", () => {
  git("switch", "-q", "-c", "upstream-work", "upstream/main");
  write("apps/mobile/a.ts", "2");
  write("apps/mobile/c.ts", "1");
  commit("upstream 2");
  git("update-ref", "refs/remotes/upstream/main", "HEAD");
  git("switch", "-q", "main");
  assert.deepStrictEqual(problems(), []);

  git("merge", "-q", "--no-ff", "--no-commit", "upstream/main");
  assert.deepStrictEqual(problems(), []);
  write("apps/mobile/c.ts", "fork");
  assert.deepStrictEqual(problems(), ["apps/mobile/c.ts"]);
  write("apps/mobile/c.ts", "1");
  commit("merge upstream");
  assert.deepStrictEqual(problems(), []);
});

it("passes while a branch that is behind merges a fork main with newer upstream work", () => {
  git("switch", "-q", "-c", "feature");
  write("feature.ts", "1");
  commit("feature");
  git("switch", "-q", "-c", "upstream-work", "upstream/main");
  write("apps/mobile/a.ts", "2");
  commit("upstream 2");
  git("update-ref", "refs/remotes/upstream/main", "HEAD");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "merge upstream", "upstream/main");
  git("switch", "-q", "feature");

  git("merge", "-q", "--no-ff", "--no-commit", "main");
  assert.deepStrictEqual(problems(), []);
  write("apps/mobile/a.ts", "fork");
  assert.deepStrictEqual(problems(), ["apps/mobile/a.ts"]);
});
