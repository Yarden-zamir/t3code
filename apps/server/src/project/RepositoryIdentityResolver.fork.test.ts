import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as KeptRepositoryIdentity from "../fork/keptRepositoryIdentity.ts";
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

  it.effect("asks Git again after 15 minutes only for a checkout whose own config changed", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kept-identity-test-" });
      const runner = yield* ProcessRunner.ProcessRunner;
      let starts = 0;
      const resolver = yield* KeptRepositoryIdentity.make({}).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, {
          run: (input) =>
            Effect.suspend(() => {
              if (input.args[0] === "-C") starts++;
              return runner.run(input);
            }),
        }),
      );
      const url = (name: string) => `https://github.com/owner/${name}.git`;
      const clone = Effect.fnUntraced(function* (folder: string, name: string) {
        yield* git(base, ["init", folder]);
        yield* git(folder, ["remote", "add", "origin", url(name)]);
      });
      const main = path.join(base, "main");
      const linked = path.join(base, "linked");
      const other = path.join(base, "other");
      yield* clone(main, "one");
      yield* clone(other, "two");
      const author = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
      yield* git(main, [...author, "commit", "--allow-empty", "-m", "first"]);
      yield* git(main, ["worktree", "add", linked]);
      const sweepAfter = Effect.fnUntraced(function* (minutes: number) {
        yield* TestClock.adjust(`${minutes} minutes`);
        starts = 0;
        return yield* Effect.forEach([main, linked, other], (cwd) =>
          resolver.resolve(cwd).pipe(Effect.map((found) => found?.name)),
        );
      });

      expect(yield* sweepAfter(0)).toEqual(["one", "one", "two"]);
      expect(starts).toBe(9);
      for (const _age of [16, 32, 48]) {
        expect(yield* sweepAfter(16)).toEqual(["one", "one", "two"]);
        expect(starts).toBe(0);
      }
      yield* sweepAfter(16);
      expect(starts).toBe(9);
      starts = 0;
      yield* resolver.resolve(main, { refresh: true });
      expect(starts).toBe(3);

      yield* git(other, ["remote", "set-url", "origin", url("new")]);
      expect(yield* sweepAfter(16)).toEqual(["one", "one", "new"]);
      yield* git(linked, ["remote", "set-url", "origin", url("moved")]);
      expect(yield* sweepAfter(16)).toEqual(["moved", "moved", "new"]);
      yield* fileSystem.remove(other, { recursive: true });
      yield* clone(other, "again");
      expect(yield* sweepAfter(16)).toEqual(["moved", "moved", "again"]);
    }).pipe(Effect.provide(ProcessRunner.layer)),
  );
});
