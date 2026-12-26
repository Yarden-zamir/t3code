import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ForkRepositoryIdentity from "../fork/repositoryIdentity.ts";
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

  it.effect("reuses Git's answers after expiry only while an ordinary checkout is unchanged", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "t3-fork-identity-test-" })
        .pipe(Effect.flatMap(fileSystem.realPath));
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
      let afterRemoteRead = Effect.void as Effect.Effect<unknown, ProcessRunner.ProcessRunError>;
      const resolver = yield* ForkRepositoryIdentity.make().pipe(
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provideService(ProcessRunner.ProcessRunner, {
          run: Effect.fnUntraced(function* (input) {
            const [, folder = "", command = ""] = input.args;
            starts.push(`${path.basename(folder)} ${command}`);
            const output = yield* runner.run({ ...input, env: { ...input.env, ...env } });
            if (command === "remote") yield* afterRemoteRead;
            return output;
          }),
        }),
      );
      const url = (name: string) => `https://github.com/owner/${name}.git`;
      const clone = Effect.fnUntraced(function* (folder: string, name: string) {
        yield* run(base, "init", folder);
        yield* run(folder, "remote", "add", "origin", url(name));
      });
      const main = path.join(base, "main");
      const linked = path.join(base, "linked");
      const other = path.join(base, "other");
      yield* clone(main, "one");
      yield* clone(other, "two");
      yield* run(main, "config", "extensions.worktreeConfig", "true");
      const author = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
      yield* run(main, ...author, "commit", "--allow-empty", "-m", "first");
      yield* run(main, "worktree", "add", linked);

      const sweep = Effect.forEach([main, linked, other], (cwd) =>
        resolver
          .resolve(cwd)
          .pipe(Effect.map((identity) => identity?.canonicalKey.split("/").at(-1))),
      );
      // Past the resolver's own 15 minutes, so each sweep looks again.
      const nextSweep = Effect.gen(function* () {
        starts.length = 0;
        yield* TestClock.adjust("16 minutes");
        return yield* sweep;
      });

      expect(yield* sweep).toEqual(["one", "one", "two"]);
      // The first round learns the include, so the second still asks for some folders.
      yield* nextSweep;
      expect(yield* nextSweep).toEqual(["one", "one", "two"]);
      expect(starts).toEqual([]);
      yield* resolver.resolve(main, { refresh: true });
      expect(starts.toSorted()).toEqual(["main config", "main remote", "main rev-parse"]);
      yield* TestClock.adjust("1 hour");
      starts.length = 0;
      yield* sweep;
      expect(starts).toHaveLength(9);

      yield* run(linked, "remote", "set-url", "origin", url("moved"));
      expect(yield* nextSweep).toEqual(["moved", "moved", "two"]);
      yield* run(linked, "config", "--worktree", "remote.upstream.url", url("mine"));
      expect(yield* nextSweep).toEqual(["moved", "mine", "two"]);
      yield* fileSystem.remove(other, { recursive: true });
      yield* clone(other, "again");
      expect(yield* nextSweep).toEqual(["moved", "mine", "again"]);

      // Git has read the old remote when the new one is written.
      yield* run(other, "remote", "set-url", "origin", url("first"));
      afterRemoteRead = Effect.suspend(() => {
        afterRemoteRead = Effect.void;
        return run(main, "remote", "set-url", "origin", url("late"));
      });
      yield* resolver.resolve(main, { refresh: true });
      expect(yield* nextSweep).toEqual(["late", "mine", "first"]);

      // The included file did not exist until now.
      const remote = (name: string) => `[remote "upstream"]\n\turl = ${url(name)}\n`;
      yield* fileSystem.writeFileString(includedConfig, remote("global"));
      expect(yield* nextSweep).toEqual(["global", "global", "global"]);

      yield* run(other, "config", `includeIf.gitdir:${other}/.path`, path.join(base, "if"));
      yield* nextSweep;
      yield* nextSweep;
      expect(starts.toSorted()).toEqual(["other config", "other remote", "other rev-parse"]);
    }).pipe(Effect.provide([ProcessRunner.layer, NodeCrypto.layer])),
  );
});
