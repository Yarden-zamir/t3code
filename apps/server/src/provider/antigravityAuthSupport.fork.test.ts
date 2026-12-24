import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { prepareAntigravityProfile } from "./antigravityAuthSupport.ts";

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const NODE_FREE_PATH = "/nonexistent-t3-node-free-bin";

/** Runs `script` as a packaged `t3` would run: one executable file, and no Node.js on PATH. */
const prepareWith = Effect.fn(function* (script: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3 it's packaged " });
  const executable = path.join(directory, "t3");
  yield* fs.writeFileString(executable, `#!/bin/sh\n${script}\n`);
  yield* fs.chmod(executable, 0o755);
  return yield* prepareAntigravityProfile({
    profileDirectory: path.join(directory, "profile"),
    userHome: path.join(directory, "home"),
    baseEnv: { PATH: NODE_FREE_PATH },
  }).pipe(
    Effect.provideService(HostProcess.IsExecutable, true),
    Effect.provideService(HostProcess.ExecutablePath, executable),
  );
});

const runsBin = Effect.gen(function* () {
  const path = yield* Path.Path;
  const bin = yield* path.fromFileUrl(new URL("../bin.ts", import.meta.url));
  return `exec ${[process.execPath, bin].map(shellQuote).join(" ")} "$@"`;
});

it.layer(NodeServices.layer)("Antigravity browser helper in a packaged build", (it) => {
  const posixTest = it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32");

  posixTest("hands over the sign-in URL without Node.js on PATH", () =>
    Effect.gen(function* () {
      const profile = yield* prepareWith(yield* runsBin);
      const url = `https://accounts.example.test/o?state='a"b'&code=$HOME`;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      // A shell splits these quotes as Python's shlex does.
      const child = yield* spawner.spawn(
        ChildProcess.make(
          "/bin/sh",
          ["-c", profile.browserCommand.replace("'%s'", '"$1"'), "sh", url],
          {
            env: { PATH: NODE_FREE_PATH },
            extendEnv: false,
          },
        ),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(child.stdout)),
          Stream.mkString(Stream.decodeText(child.stderr)),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      expect({ stdout, stderr, exitCode: Number(exitCode) }).toEqual({
        stdout: "",
        stderr: `__T3_ANTIGRAVITY_AUTH_URL__${JSON.stringify(url)}\n`,
        exitCode: 0,
      });
    }),
  );

  posixTest("refuses an executable that does not act as the browser helper", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(prepareWith("echo unknown command >&2; exit 1"));
      expect(error).toMatchObject({
        detail: "Antigravity browser suppression could not be verified.",
      });
    }),
  );
});
