import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as KeptGitReads from "../fork/keptGitReads.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const processRunner = yield* ProcessRunner.ProcessRunner;
    return yield* processRunner.run({
      command: "git",
      args: ["-C", cwd, ...args],
    });
  }).pipe(Effect.provide(ProcessRunner.layer));

it.layer(NodeServices.layer)("RepositoryIdentityResolverLive", (it) => {
  it.effect("names a fork checkout by its origin while preferOriginRemote is on", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-repository-identity-prefer-origin-test-",
      });
      yield* git(cwd, ["init"]);
      yield* git(cwd, ["remote", "add", "origin", "git@github.com:julius/t3code-fork.git"]);
      yield* git(cwd, ["remote", "add", "upstream", "git@github.com:T3Tools/t3code.git"]);
      // The explicit setting outranks the remote that `gh repo set-default` picked.
      yield* git(cwd, ["config", "remote.upstream.gh-resolved", "base"]);

      let preferOrigin = true;
      const resolver = yield* RepositoryIdentityResolver.make({
        preferOriginRemote: Effect.sync(() => preferOrigin),
      }).pipe(Effect.provide(ProcessRunner.layer));

      const fork = yield* resolver.resolve(cwd);
      expect(fork?.canonicalKey).toBe("github.com/julius/t3code-fork");
      expect(fork?.locator.remoteName).toBe("origin");
      expect(fork?.origin).toBeUndefined();

      // Turning the setting off takes effect without a refresh.
      preferOrigin = false;
      expect((yield* resolver.resolve(cwd))?.canonicalKey).toBe("github.com/t3tools/t3code");
    }),
  );

  it.effect("starts no Git across expiries until a config file behind a checkout changes", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kept-identity-test-" });
      const globalConfig = path.join(base, "home.gitconfig");
      const includedConfig = path.join(base, "included.gitconfig");
      yield* fileSystem.writeFileString(globalConfig, `[include]\n\tpath = ${includedConfig}\n`);

      const runner = yield* ProcessRunner.ProcessRunner;
      const env = { GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" };
      const run = (cwd: string, ...args: ReadonlyArray<string>) =>
        runner
          .run({ command: "git", args: ["-C", cwd, ...args], env })
          .pipe(Effect.tap((result) => Effect.sync(() => expect(result.code).toBe(0))));
      const starts: Array<string> = [];
      const resolver = yield* KeptGitReads.makeRepositoryIdentity().pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, {
          run: (input) =>
            Effect.suspend(() => {
              starts.push(input.args.join(" "));
              return runner.run({ ...input, env: { ...input.env, ...env } });
            }),
        }),
      );

      const main = path.join(base, "main");
      const linked = path.join(base, "linked");
      const nested = path.join(linked, "packages");
      const other = path.join(base, "other");
      const plain = path.join(base, "plain");
      const clone = Effect.fnUntraced(function* (folder: string, repository: string) {
        yield* run(base, "init", folder);
        yield* run(folder, "remote", "add", "origin", `https://github.com/${repository}.git`);
      });
      yield* clone(main, "owner/one");
      yield* clone(other, "owner/two");
      yield* run(main, "config", "extensions.worktreeConfig", "true");
      const identity = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
      yield* run(main, ...identity, "commit", "--allow-empty", "-m", "first");
      yield* run(main, "worktree", "add", linked);
      yield* fileSystem.makeDirectory(nested);
      yield* fileSystem.makeDirectory(plain);
      const sweep = Effect.forEach([main, linked, nested, other, plain], (cwd) =>
        resolver
          .resolve(cwd)
          .pipe(Effect.map((resolved) => resolved?.canonicalKey.split("/").at(-1) ?? null)),
      );
      // Past the resolver's own 15 minutes, so each sweep would ask Git again.
      const nextSweep = Effect.gen(function* () {
        starts.length = 0;
        yield* TestClock.adjust("16 minutes");
        return yield* sweep;
      });

      expect(yield* sweep).toEqual(["one", "one", "one", "two", null]);
      expect(yield* nextSweep).toEqual(["one", "one", "one", "two", null]);
      expect(starts).toEqual([]);
      // Every new branch writes to the shared config.
      yield* run(main, "config", "branch.topic.merge", "refs/heads/topic");
      expect(yield* nextSweep).toEqual(["one", "one", "one", "two", null]);
      expect(starts).toEqual([]);

      // Asked for in one worktree, a changed remote shows in all of them.
      yield* run(linked, "remote", "set-url", "origin", "https://github.com/owner/moved.git");
      expect(yield* nextSweep).toEqual(["moved", "moved", "moved", "two", null]);
      yield* run(main, "remote", "add", "upstream", "https://github.com/owner/parent.git");
      expect(yield* nextSweep).toEqual(["parent", "parent", "parent", "two", null]);
      yield* run(linked, "remote", "remove", "upstream");
      expect(yield* nextSweep).toEqual(["moved", "moved", "moved", "two", null]);
      yield* run(
        linked,
        "config",
        "--worktree",
        "remote.upstream.url",
        "https://github.com/owner/mine.git",
      );
      expect(yield* nextSweep).toEqual(["moved", "mine", "mine", "two", null]);
      yield* run(linked, "config", "--worktree", "--unset", "remote.upstream.url");

      yield* fileSystem.remove(other, { recursive: true });
      yield* clone(other, "owner/again");
      yield* run(base, "init", plain);
      yield* run(plain, "remote", "add", "origin", "https://github.com/owner/new.git");
      expect(yield* nextSweep).toEqual(["moved", "moved", "moved", "again", "new"]);

      // The included file did not exist until now.
      yield* fileSystem.writeFileString(
        includedConfig,
        '[remote "upstream"]\n\turl = https://github.com/owner/global.git\n',
      );
      expect(yield* nextSweep).toEqual(["global", "global", "global", "global", "global"]);

      starts.length = 0;
      yield* resolver.resolve(nested, { refresh: true });
      expect(starts.map((args) => args.split(" ")[2]).toSorted()).toEqual([
        "config",
        "remote",
        "rev-parse",
      ]);
    }).pipe(Effect.provide(ProcessRunner.layer)),
  );
});
