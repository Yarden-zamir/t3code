import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { LookupReads } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";

const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

it.effect(
  "checkpoints reuse a confirmed miss but still fail when the repository becomes unreadable",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped();
      let calls = 0;
      let stderr = "fatal: not a git repository";
      const registry = VcsDriverRegistry.layer.pipe(
        Layer.provide(
          Layer.succeed(VcsProcess.VcsProcess, {
            run: () =>
              Effect.sync(() => {
                calls++;
                return {
                  exitCode: ChildProcessSpawner.ExitCode(128),
                  stdout: "",
                  stderr,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                };
              }),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const vcs = yield* VcsDriverRegistry.VcsDriverRegistry;
        const checkpoints = yield* CheckpointStore.make;
        assert.isFalse(yield* checkpoints.isGitRepository(cwd));
        assert.isFalse(yield* checkpoints.isGitRepository(cwd));
        assert.equal(calls, 1);
        yield* fs.makeDirectory(path.join(cwd, ".git"));
        stderr = "fatal: unable to read config file";
        assert.isNull(yield* vcs.detect({ cwd }));
        const error = yield* Effect.flip(checkpoints.isGitRepository(cwd));
        assert.equal(error._tag, "VcsProcessExitError");
        assert.equal(calls, 3);
      }).pipe(Effect.provide(registry));
    }).pipe(Effect.provide(services)),
);

it.effect(
  "provider detection reuses only a matching pull request lookup within its byte limit",
  () =>
    Effect.gen(function* () {
      const remote = (url: string) => `origin\t${url} (fetch)\norigin\t${url} (push)\n`;
      const current = "https://example.org/current.git";
      const previous = "https://example.org/previous.git";
      let calls = 0;
      const driver = yield* GitVcsDriver.makeVcsDriverShape().pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: () =>
            Effect.sync(() => {
              calls++;
              return {
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: remote(current),
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              };
            }),
        }),
      );
      const list = (cwd: string, url: string) =>
        driver
          .listRemotes(cwd)
          .pipe(
            Effect.provideService(
              LookupReads,
              new Map([["/repo", { remotes: remote(url), resolved: "" }]]),
            ),
          );
      const reused = yield* list("/repo", previous);
      assert.equal(reused.remotes[0]?.url, previous);
      assert.deepEqual(reused.remotes[0]?.pushUrl, Option.some(previous));
      assert.equal(calls, 0);
      assert.equal((yield* list("/other", previous)).remotes[0]?.url, current);
      assert.equal((yield* list("/repo", "é".repeat(20_000))).remotes[0]?.url, current);
      assert.equal((yield* driver.listRemotes("/repo")).remotes[0]?.url, current);
      assert.equal(calls, 3);
    }).pipe(Effect.provide(services)),
);
