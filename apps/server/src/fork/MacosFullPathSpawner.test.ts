import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as MacosFullPathSpawner from "./MacosFullPathSpawner.ts";

it.live("macOS starts the file that the bare name starts, also when that file cannot run", () =>
  Effect.gen(function* () {
    const { spawn, string } = yield* ChildProcessSpawner.ChildProcessSpawner;
    const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const files = `mkdir a b no off shim; for d in a b no off .; do printf '#!/bin/sh\necho '$d >$d/gh; chmod +x $d/gh; done
      echo '#!/none' >no/gh; chmod -x off/gh; cp b/gh b/git; ln -s /usr/bin/git shim/git`;
    yield* string(ChildProcess.make(files, [], { cwd, shell: true }));
    for (const [name, path, ...starts] of [
      ["gh", "$/none:$/a:$/b", "$/a/gh"],
      ["gh", "$/no:$/b", "$/no/gh", "gh"],
      ...["$/off:$/b", "$/a/../b", ":$/b", "rel:$/b"].map((value) => ["gh", value, "gh"]),
      // Nothing behind the folder that decides is searched.
      ...["$/b:", "$/b:~/c", "$/b:rel", "$/b:$/a/.."].map((value) => ["gh", value, "$/b/gh"]),
      ["git", "$/shim:$/b", "git"],
    ].map((row) => row.map((value) => value.replaceAll("$", cwd)))) {
      const command = ChildProcess.make(name!, [], { cwd, env: { PATH: path } });
      const run = ChildProcessSpawner.ChildProcessSpawner.use((spawner) => spawner.string(command));
      const started: string[] = [];
      const recording = ChildProcessSpawner.make(
        (c) => (started.push((c as ChildProcess.StandardCommand).command), spawn(c)),
      );
      const full = MacosFullPathSpawner.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, recording),
            Layer.succeed(HostProcess.Platform, "darwin"),
          ),
        ),
      );
      expect(yield* run.pipe(Effect.provide(full)), path).toEqual(yield* run);
      expect(started, path).toEqual(starts);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
