import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as IdentityConfig from "../fork/repositoryIdentityConfig.ts";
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

  it.effect(
    "spreads the reads of folders that one sweep filled together, none later than before",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const parent = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-repository-identity-turns-",
        });
        const folders = Array.from({ length: 60 }, (_, index) => `${parent}/${index}`);
        yield* Effect.forEach(folders, (folder) => fs.makeDirectory(folder));
        let minute = 0;
        const reads = new Map<string, Array<number>>();
        const resolver = yield* RepositoryIdentityResolver.make().pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, {
            run: ({ args }) =>
              Effect.sync(() => {
                const folder = args[1] ?? "";
                if (args.includes("rev-parse") || args.includes("-v")) {
                  const key = `${args.includes("-v") ? "remotes" : "root"} ${folder}`;
                  reads.set(key, [...(reads.get(key) ?? []), minute]);
                }
                return {
                  stdout: args.includes("rev-parse")
                    ? `${folder}\n`
                    : "origin\tgit@github.com:acme/web.git (fetch)\n",
                  stderr: "",
                  code: ChildProcessSpawner.ExitCode(0),
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                };
              }),
          }),
        );
        for (; minute <= 75; minute += 1) {
          yield* Effect.forEach(folders, (folder) => resolver.resolve(folder));
          yield* TestClock.adjust("1 minute");
        }

        expect(reads.size).toBe(2 * folders.length);
        // Apart, a nested checkout that lost its `.git` would show its folder with the outer remote.
        for (const folder of folders)
          expect(reads.get(`root ${folder}`)).toEqual(reads.get(`remotes ${folder}`));
        const perMinute = new Map<number, number>();
        for (const minutes of reads.values()) {
          const gaps = minutes.slice(1).map((at, index) => at - (minutes[index] ?? 0));
          // The first answer lives until the turn of the folder. After that every period is a full one.
          expect(Math.max(...gaps)).toBeLessThanOrEqual(15);
          expect(gaps.slice(1).every((gap) => gap === 15)).toBe(true);
          for (const at of minutes.slice(1)) perMinute.set(at, (perMinute.get(at) ?? 0) + 1);
        }
        expect(Math.max(...perMinute.values())).toBeLessThan(folders.length);

        // Two folders of one repository, read a second apart, expire together or one second apart.
        const turns = yield* IdentityConfig.makeTurns(Duration.minutes(15));
        const now = Effect.map(Clock.currentTimeMillis, (at) => [
          at,
          Duration.toMillis(turns("/")),
        ]);
        for (let second = 0; second < 900; second += 1) {
          const [first = 0, firstLife = 0] = yield* now;
          yield* TestClock.adjust("1 second");
          const [next = 0, nextLife = 0] = yield* now;
          expect(firstLife <= 1_000 || first + firstLife === next + nextLife).toBe(true);
        }
      }),
  );

  // `~/` reads the HOME of the server, which its Git processes inherit.
  it.effect.each(["absolute", "~/"])(
    "keeps a no-remote miss until the one file its Git config includes changes (%s path)",
    (written) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-repository-identity-include-",
        });
        yield* git(cwd, ["init"]);
        const globalConfig = `${cwd}/home.gitconfig`;
        const included = `${cwd}/included.gitconfig`;
        const includedPath = written === "~/" ? "~/included.gitconfig" : included;
        // Git follows the link and then goes up, to `real/included.gitconfig`.
        const linkedPath = `${written === "~/" ? "~" : cwd}/link/../included.gitconfig`;
        yield* fs.makeDirectory(`${cwd}/real/folder`, { recursive: true });
        yield* fs.symlink(`${cwd}/real/folder`, `${cwd}/link`);
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv("HOME", cwd)),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );
        const remote = '[remote "origin"]\n\turl = git@github.com:acme/web.git\n';
        let configReads = 0;
        let duringRead = Effect.void;
        const runner = yield* ProcessRunner.ProcessRunner;
        const resolver = yield* RepositoryIdentityResolver.make().pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, {
            run: (input) =>
              Effect.gen(function* () {
                const result = yield* runner.run({
                  ...input,
                  env: {
                    ...input.env,
                    GIT_CONFIG_GLOBAL: globalConfig,
                    GIT_CONFIG_NOSYSTEM: "1",
                  },
                });
                if (input.args.includes("--get-regexp")) {
                  configReads += 1;
                  // The second read is the one whose answer is kept.
                  if (configReads === 2) yield* duringRead;
                }
                return result;
              }),
          }),
          Effect.provideService(IdentityConfig.ExpireInTurns, false),
        );
        // Two minutes outlast the one minute that a miss lives without a stamp.
        const nextSweep = Effect.gen(function* () {
          yield* TestClock.adjust("2 minutes");
          configReads = 0;
          const identity = yield* resolver.resolve(cwd);
          return [identity?.canonicalKey ?? null, configReads > 0 ? "read" : "kept"];
        });
        const include = (lines: string) =>
          Effect.andThen(fs.writeFileString(globalConfig, lines), nextSweep);
        const kept = [null, "kept"];
        const read = [null, "read"];

        // Everything but one existing file at an absolute path keeps asking Git. A file that is
        // missing at first is one of those until it exists.
        yield* include(`[include]\n\tpath = ${includedPath}\n`);
        expect(yield* nextSweep).toEqual(read);
        expect(yield* nextSweep).toEqual(read);
        yield* fs.writeFileString(included, "");
        expect(yield* nextSweep).toEqual(read);
        expect(yield* nextSweep).toEqual(kept);
        for (const lines of [
          `[include]\n\tpath = included.gitconfig\n`,
          `[include]\n\tpath = "${includedPath}\\nmore"\n`,
          `[include]\n\tpath = "${includedPath}\\n"\n`,
          `[include]\n\tpath = ${linkedPath}\n`,
          `[includeIf "gitdir:/nowhere/"]\n\tpath = ${includedPath}\n`,
          `[include]\n\tpath = ${includedPath}\n\tpath = ${includedPath}\n`,
        ]) {
          yield* include(lines);
          expect(yield* nextSweep).toEqual(read);
          expect(yield* nextSweep).toEqual(read);
        }
        yield* include(`[include]\n\tpath = ${includedPath}\n`);
        yield* nextSweep;
        expect(yield* nextSweep).toEqual(kept);

        // Without the include the file is no longer watched.
        yield* include("");
        yield* nextSweep;
        yield* fs.writeFileString(included, "# unused\n");
        expect(yield* nextSweep).toEqual(kept);
        yield* include(`[include]\n\tpath = ${includedPath}\n`);
        yield* nextSweep;

        // A nested include is a second file, which the stamp does not hold.
        yield* fs.writeFileString(included, `[include]\n\tpath = ${cwd}/nested.gitconfig\n`);
        expect(yield* nextSweep).toEqual(read);
        expect(yield* nextSweep).toEqual(read);

        // A change while Git reads shows at the next read, although that read had printed no remote.
        yield* fs.writeFileString(included, "# plain\n");
        yield* nextSweep;
        yield* fs.writeFileString(included, "# plain again\n");
        duringRead = Effect.orDie(fs.writeFileString(included, remote));
        expect(yield* nextSweep).toEqual(read);
        duringRead = Effect.void;
        expect((yield* resolver.resolve(cwd))?.canonicalKey).toBe("github.com/acme/web");
      }).pipe(Effect.provide(ProcessRunner.layer)),
  );
});
