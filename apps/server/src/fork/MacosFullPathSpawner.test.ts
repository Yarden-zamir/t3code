import * as NodeDiagnosticsChannel from "node:diagnostics_channel";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as MacosFullPathSpawner from "./MacosFullPathSpawner.ts";

const fullPath = Effect.provide(MacosFullPathSpawner.layer.pipe(Layer.provide(NodeServices.layer)));
const output = (command: ChildProcess.Command) =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) => spawner.string(command));

const makePrograms = Effect.gen(function* () {
  const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const files = `mkdir a b no off shim killed; for d in a b no off killed .; do printf '#!/bin/sh\necho '$d >$d/gh; chmod +x $d/gh; done
    echo '#!/none' >no/gh; chmod -x off/gh; printf '\nkill -9 $$' >>killed/gh; cp b/gh b/git; cp b/gh shim/gh; ln -s /usr/bin/git shim/git`;
  yield* output(ChildProcess.make(files, [], { cwd, shell: true }));
  return cwd;
});

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("MacosFullPathSpawner", () => {
  it.live("starts the file that the bare name starts, also when that file cannot run", () =>
    Effect.gen(function* () {
      const cwd = yield* makePrograms;
      const started: string[] = [];
      const record = (message: unknown) =>
        started.push((message as { options: { file: string } }).options.file);
      NodeDiagnosticsChannel.subscribe("tracing:child_process.spawn:start", record);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() =>
          NodeDiagnosticsChannel.unsubscribe("tracing:child_process.spawn:start", record),
        ),
      );
      for (const [name, path, ...starts] of [
        ["gh", "$/none:$/a:$/b", "$/a/gh"],
        ["gh", "$/no:$/b", "$/no/gh", "gh"],
        ...["$/off:$/b", "$/a/../b", ":$/b", "rel:$/b"].map((value) => ["gh", value, "gh"]),
        // Nothing behind the folder that decides is searched.
        ...["$/b:", "$/b:~/c", "$/b:rel", "$/b:$/a/.."].map((value) => ["gh", value, "$/b/gh"]),
      ].map((row) => row.map((value) => value.replaceAll("$", cwd)))) {
        const command = ChildProcess.make(name!, [], { cwd, env: { PATH: path } });
        const native = yield* output(command);
        started.length = 0;
        expect(yield* output(command).pipe(fullPath), path).toBe(native);
        expect(started, path).toEqual(starts);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // Only looked up: without developer tools, a start of the shim opens an install dialog.
  it.live("leaves a link to Apple's git shim to the bare name", () =>
    Effect.gen(function* () {
      const cwd = yield* makePrograms;
      const path = `${cwd}/shim:${cwd}/b`;
      expect(MacosFullPathSpawner.fullPath("gh", path)).toBe(`${cwd}/shim/gh`);
      expect(MacosFullPathSpawner.fullPath("git", path)).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("searches the PATH of the moment of the start", () =>
    Effect.gen(function* () {
      const cwd = yield* makePrograms;
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
      vi.stubEnv("PATH", `${cwd}/a`);
      const start = yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
        Effect.succeed(spawner.string(ChildProcess.make("gh", []))),
      ).pipe(fullPath);
      vi.stubEnv("PATH", `${cwd}/b`);
      expect(yield* start).toBe("b\n");
      vi.stubEnv("PATH", `${cwd}/a`);
      expect(yield* start).toBe("a\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reports a failed start and a killed child as the bare name does", () =>
    Effect.gen(function* () {
      const cwd = yield* makePrograms;
      for (const folder of ["no", "killed"]) {
        const failure = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
          spawner.exitCode(ChildProcess.make("gh", [], { env: { PATH: `${cwd}/${folder}` } })),
        ).pipe(
          Effect.flip,
          Effect.map((error) => [error.message, String(error.reason.cause)]),
        );
        const reported = yield* failure.pipe(fullPath);
        expect(reported).toEqual(yield* failure);
        expect(reported.join()).not.toContain(cwd);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
