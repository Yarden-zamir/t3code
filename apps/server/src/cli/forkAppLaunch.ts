/** Fork: lets `t3 app` find and start the desktop app that it belongs to. macOS only. */
import type { DesktopAppActivationRequest } from "@t3tools/contracts/desktopAppActivation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import * as ProcessRunner from "../processRunner.ts";

/** How long a started app may take until it listens. */
const START_TIMEOUT = Duration.seconds(30);

/** The rest stays here: the credentials of an agent shell, or `ELECTRON_RUN_AS_NODE`. */
const APP_ENVIRONMENT: ReadonlySet<string> = new Set([
  "HOME",
  "LANG",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TMPDIR",
  "USER",
]);

/**
 * The folder of the control socket. The app has it from launchd as TMPDIR, which a process that
 * launchd starts for something else can lack.
 */
export const desktopTempDir = Effect.fn("cli.app.desktopTempDir")(function* (fallback: string) {
  const environment = yield* HostProcess.Environment;
  if ((yield* HostProcess.Platform) !== "darwin" || environment.TMPDIR) return fallback;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const result = yield* processRunner
    .run({ command: "/usr/bin/getconf", args: ["DARWIN_USER_TEMP_DIR"] })
    .pipe(Effect.orElseSucceed(() => null));
  return (result?.code === 0 && result.stdout.trim()) || fallback;
}, Effect.provide(ProcessRunner.layer));

/**
 * Starts the app whose bundle holds this command. False when there is none, or when another T3
 * home is asked for, which the started app would not use.
 */
const startDesktopApp = Effect.fn("cli.app.startDesktopApp")(function* (baseDir: string) {
  const path = yield* Path.Path;
  if ((yield* HostProcess.Platform) !== "darwin") return false;
  if (baseDir !== path.join(yield* HostProcess.HomeDirectory, ".t3")) return false;
  const executable = yield* HostProcess.ExecutablePath;
  const [, script = ""] = yield* HostProcess.Arguments;
  const bundle = /^.+?\.app(?=\/Contents\/MacOS\/)/u.exec(executable)?.[0];
  // Electron of a dev checkout is a bundle too, and holds no `t3`.
  if (bundle === undefined || !script.startsWith(`${bundle}/`)) return false;
  const environment = yield* HostProcess.Environment;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const result = yield* processRunner
    .run({
      command: "/usr/bin/open",
      args: [bundle],
      env: Object.fromEntries(
        Object.entries(environment).map(([name, value]) => [
          name,
          APP_ENVIRONMENT.has(name) ? value : undefined,
        ]),
      ),
    })
    .pipe(Effect.orElseSucceed(() => null));
  return result?.code === 0;
}, Effect.provide(ProcessRunner.layer));

/** Starts the app when the request finds none, and asks again until it listens. */
export const orStartDesktopApp =
  (baseDir: string, isAppDown: (error: { readonly cause: unknown }) => boolean) =>
  <A, E extends { readonly cause: unknown }, R>(request: Effect.Effect<A, E, R>) =>
    request.pipe(
      Effect.catchIf(isAppDown, (error) =>
        Effect.flatMap(startDesktopApp(baseDir), (isStarted) =>
          isStarted ? Effect.retry(request, untilStarted(isAppDown)) : Effect.fail(error),
        ),
      ),
    );

const untilStarted = <E>(isAppDown: (error: E) => boolean) => ({
  while: isAppDown,
  schedule: Schedule.spaced("500 millis").pipe(Schedule.upTo({ duration: START_TIMEOUT })),
});

export const openFailure = (failed: { readonly workspaceRoot: string; readonly code: string }) =>
  failed.code === "request-timeout"
    ? `T3 Code was too slow to open ${failed.workspaceRoot}. Its project may already be in the list. Run the command again.`
    : `T3 Code could not open ${failed.workspaceRoot} (${failed.code}).`;

/** The app may open the project a little shorter than this command waits for its answer. */
export function withDeadline(
  request: DesktopAppActivationRequest,
  patienceMs: number,
): DesktopAppActivationRequest {
  // oxlint-disable-next-line effecttsgo/global-date -- The app compares this with its own clock, in another process.
  return { ...request, expiresAt: Date.now() + patienceMs - 1_000 };
}
