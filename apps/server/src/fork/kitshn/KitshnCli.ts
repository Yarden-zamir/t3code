/**
 * Fork: runs the machine's kitshn 3 CLI. A call of an agent runs as that agent's thread: T3 asks
 * the daemon for an attestation of the thread subject and passes it in `KITSHN_ATTEST`, so the CLI
 * calls kitshn as that subject and never as the whole machine (kitshn
 * packages/daemon/src/v3/machine-cli.ts).
 */
import {
  KITSHN_ATTEST_ENV,
  KITSHN_ATTEST_FILE_ENV,
  THREAD_CREDENTIAL_AUTHORIZATION_ENV,
} from "@t3tools/provider-core/server/forkThreadCredential";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../processRunner.ts";
import * as KitshnConnection from "./KitshnConnection.ts";

/** The documented install path of kitshn. It goes before PATH, where KitSHn 1 can come first. */
const KITSHN_HOME_PATH = [".local", "bin", "kitshn"] as const;
const DEFAULT_RUN_TIMEOUT = Duration.seconds(150);
const VERSION_TIMEOUT = "30 seconds";
// The server env can hold the credentials of an agent shell that started it; kitshn skips "".
const NO_CREDENTIAL = {
  [THREAD_CREDENTIAL_AUTHORIZATION_ENV]: "",
  [KITSHN_ATTEST_ENV]: "",
  [KITSHN_ATTEST_FILE_ENV]: "",
};

/** kitshn `EXIT.asked`: the op waits for an approver, and stderr names the /ask link. */
export const ASKED_EXIT_CODE = 3;

/** The answer of `kitshn version --json` of kitshn 3 (kitshn packages/daemon/src/v3/main.ts). */
const Kitshn3Version = Schema.Struct({
  product: Schema.Literal("kitshn"),
  generation: Schema.Literal(3),
  version: Schema.String,
  protocol: Schema.String,
});
const decodeKitshn3Version = Schema.decodeUnknownOption(Schema.fromJsonString(Kitshn3Version));

/** Who a kitshn call acts as: an attested subject, and the Member set that its first call joins. */
export interface Claim {
  /** No `/` and no whitespace (kitshn core/attest.ts). */
  readonly subject: string;
  readonly group?: typeof KitshnConnection.AGENTS_GROUP;
}

/** An agent thread: kitshn puts its leaf in the Member set `<placeId>/t3:agents`. */
export const threadClaim = (threadId: string): Claim => ({
  subject: `thread-${threadId}`,
  group: KitshnConnection.AGENTS_GROUP,
});

/** The owner in a shell (`t3 tool call` without a thread credential): no agent. */
export const SHELL_CLAIM: Claim = { subject: "shell" };

/** The last stderr line that is not empty. */
export const lastLine = (stderr: string) =>
  stderr
    .split("\n")
    .map((line) => line.trim())
    .findLast((line) => line !== "");

const ASK_PATH = "/ask/";

/** The Ask id in the /ask link that kitshn prints for a call that waits for an approver. */
export const askIdOf = (stderr: string): string | null => {
  const at = stderr.lastIndexOf(ASK_PATH);
  if (at < 0) return null;
  const rest = stderr.slice(at + ASK_PATH.length);
  const end = [...rest].findIndex((char) => char.trim() === "" || "/?#".includes(char));
  const id = end < 0 ? rest : rest.slice(0, end);
  if (id === "") return null;
  // kitshn encodes the id in the link (askLink of kitshn packages/kitshn/src/v3/client.ts).
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
};

export class KitshnCliError extends Schema.TaggedError<KitshnCliError>()("KitshnCliError", {
  reason: Schema.Literals(["not_installed", "not_kitshn_3", "run_failed", "timed_out"]),
  message: Schema.String,
}) {}

export interface KitshnCliOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface KitshnCliRunOptions {
  readonly timeout?: Duration.Duration;
  /** Each stdout chunk as it comes, for a stream op. */
  readonly onStdout?: (chunk: Uint8Array) => void;
  /** The stdin of kitshn, for `op --input -`. */
  readonly stdin?: string;
}

export class KitshnCli extends Context.Service<
  KitshnCli,
  {
    /** Runs `kitshn <args>` as the attested subject of `claim`. A timeout fails. */
    readonly run: (
      args: ReadonlyArray<string>,
      claim: Claim,
      options?: KitshnCliRunOptions,
    ) => Effect.Effect<KitshnCliOutput, KitshnCliError | KitshnConnection.KitshnRequestError>;
    /**
     * K-602: `kitshn join <code> --server <server>` as the server user, which joins this machine
     * and starts its daemon. Its output, or the reason that it failed.
     */
    readonly join: (input: {
      readonly code: string;
      readonly server: string;
    }) => Effect.Effect<KitshnCliOutput, KitshnCliError>;
  }
>()("t3/fork/kitshn/KitshnCli") {}

const fail = (reason: KitshnCliError["reason"], message: string) =>
  new KitshnCliError({ reason, message });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const kitshn = yield* KitshnConnection.KitshnConnection;
  /** Per path and mtime, so an update or a new install is checked again. */
  const checked = new Map<string, boolean>();

  /** `~/.local/bin/kitshn`, then each `kitshn` on PATH, which the server reads from the login shell at start. */
  const candidates = Effect.gen(function* () {
    const home = yield* HostProcess.HomeDirectory;
    const env = yield* HostProcess.Environment;
    const windows = (yield* HostProcess.Platform) === "win32";
    const name = windows ? "kitshn.exe" : "kitshn";
    // K-625: the Windows join puts kitshn in %LOCALAPPDATA%\Programs\kitshn.
    const installed = windows
      ? path.join(
          env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"),
          "Programs",
          "kitshn",
          name,
        )
      : path.join(home, ...KITSHN_HOME_PATH);
    // A relative entry would make the spawn search PATH again, so the checked file may not run.
    const pathDirectories = (env.PATH ?? env.Path ?? "")
      .split(windows ? ";" : ":")
      .filter((entry) => path.isAbsolute(entry));
    return {
      windows,
      files: [
        ...new Set([installed, ...pathDirectories.map((directory) => path.join(directory, name))]),
      ],
    };
  });

  const isKitshn3 = Effect.fn("KitshnCli.isKitshn3")(function* (
    binary: string,
    mtime: Option.Option<Date>,
  ) {
    const key = Option.map(mtime, (date) => `${binary}\0${date.getTime()}`);
    if (Option.isSome(key) && checked.has(key.value)) return checked.get(key.value) === true;
    const output = yield* runner
      .run({
        command: binary,
        args: ["version", "--json"],
        env: NO_CREDENTIAL,
        timeout: VERSION_TIMEOUT,
      })
      .pipe(Effect.option);
    const result =
      Option.isSome(output) &&
      output.value.code === 0 &&
      Option.isSome(decodeKitshn3Version(output.value.stdout));
    if (Option.isSome(key)) checked.set(key.value, result);
    return result;
  });

  const binary = Effect.gen(function* () {
    const refused: Array<string> = [];
    const { windows, files } = yield* candidates;
    for (const candidate of files) {
      const info = yield* fileSystem.stat(candidate).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") continue;
      // Windows has no execute bit; the `.exe` name marks a program there.
      if (!windows && (info.value.mode & 0o111) === 0) continue;
      if (yield* isKitshn3(candidate, info.value.mtime)) return candidate;
      refused.push(candidate);
    }
    return yield* refused.length === 0
      ? fail("not_installed", "This machine has no kitshn 3. Join it to kitshn.")
      : fail(
          "not_kitshn_3",
          `This machine has no kitshn 3. Install kitshn 3. Found, but not kitshn 3: ${refused.join(", ")}.`,
        );
  });

  const spawn = (
    command: string,
    args: ReadonlyArray<string>,
    env: Readonly<Record<string, string>>,
    options: KitshnCliRunOptions,
  ) => {
    const timeout = options.timeout ?? DEFAULT_RUN_TIMEOUT;
    return runner
      .run({
        command,
        args: [...args],
        env,
        timeout,
        timeoutBehavior: "timedOutResult",
        ...(options.onStdout === undefined ? {} : { onStdoutChunk: options.onStdout }),
        ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
      })
      .pipe(
        Effect.mapError((error) =>
          fail("run_failed", `kitshn at ${command} did not run: ${error._tag}.`),
        ),
        Effect.flatMap((output) =>
          output.timedOut || output.code === null
            ? Effect.fail(
                fail("timed_out", `kitshn did not finish in ${Duration.format(timeout)}.`),
              )
            : Effect.succeed<KitshnCliOutput>({
                exitCode: Number(output.code),
                stdout: output.stdout,
                stderr: output.stderr,
              }),
        ),
      );
  };

  const run: KitshnCli["Service"]["run"] = Effect.fn("KitshnCli.run")(function* (
    args,
    claim,
    options = {},
  ) {
    const command = yield* binary;
    const ttlMs = Duration.toMillis(options.timeout ?? DEFAULT_RUN_TIMEOUT) + 60_000;
    const { token } = yield* kitshn.request({ type: "attest", ...claim, ttlMs });
    return yield* spawn(command, args, { ...NO_CREDENTIAL, [KITSHN_ATTEST_ENV]: token }, options);
  });

  const join: KitshnCli["Service"]["join"] = Effect.fn("KitshnCli.join")(function* (input) {
    const command = yield* binary;
    return yield* spawn(command, ["join", input.code, "--server", input.server], NO_CREDENTIAL, {});
  });

  return KitshnCli.of({ run, join });
});

export const layer = Layer.effect(KitshnCli, make);
