/**
 * Fork: `machine_exec` (MM-1908) as the kitshn op `exec.run` (`wait: true`), and `t3 machine exec`
 * (MM-1919) as `kitshn run`, which streams stdin and stdout over a Session. Both run as the calling
 * thread. A run that made an Ask waits for the approver until its timeout, then runs (kitshn
 * packages/core/src/exec-ops.ts).
 */
import {
  MACHINE_EXEC_MAX_OUTPUT_BYTES,
  type MachineExecInput,
  type MachineExecResult,
  MachineExecStreamChannel,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { awaitAsk } from "../kitshn/kitshnAsk.ts";
import * as KitshnCli from "../kitshn/KitshnCli.ts";
import * as KitshnConnection from "../kitshn/KitshnConnection.ts";
import * as KitshnProvider from "../kitshn/KitshnProvider.ts";
import { requireMachineExecCaller } from "./machineCallerAccess.ts";
import { NO_LINK } from "./machineAccess.ts";
import { dataFrame, type ExecSocket, PING_INTERVAL, readFrame } from "./machineExecStream.ts";

const DEFAULT_TIMEOUT_SECONDS = 30;
/** kitshn's longest `exec.run { wait: true }` timeout (WAIT_MAX_TIMEOUT_MS of kitshn core/exec-ops.ts). */
const MAX_WAIT_TIMEOUT_MS = 9 * 60_000;
/** kitshn ends a machine op after 10 minutes (MACHINE_CALL_TIMEOUT_MS of the kitshn Worker). */
const STREAM_TIMEOUT_SECONDS = 600;
/** The largest `stdin` buffered by `t3 machine exec`. */
const MAX_STDIN_BYTES = 256 * 1024;
const TRUNCATED_MARKER = `\n[output truncated at ${MACHINE_EXEC_MAX_OUTPUT_BYTES} bytes]`;
/** Legacy `exec.run` stderr text for a non-zero exit: "the command exited with <code>". */
const EXITED_WITH = "exited with ";

/** The `Done` answer of `exec.run { wait: true }` (kitshn core/exec-ops.ts). */
const ExecRunDoneOutput = Schema.Struct({
  kind: Schema.Literal("done"),
  jobId: Schema.String,
  exitCode: Schema.NullOr(Schema.Int),
  signal: Schema.NullOr(Schema.String),
  stdout: Schema.String,
  stderr: Schema.String,
  truncated: Schema.Boolean,
});
const decodeExecRunDoneOutput = Schema.decodeUnknownEffect(ExecRunDoneOutput);

/**
 * Each call acts for its own caller: the MCP request that it serves names the caller.
 *
 * @effect-expect-leaking McpInvocationContext | ThreadManagementService
 */
export class MachineExec extends Context.Service<
  MachineExec,
  {
    readonly exec: (
      input: MachineExecInput,
    ) => Effect.Effect<
      MachineExecResult,
      OrchestratorMcpFailure,
      McpInvocationContext.McpInvocationContext | ThreadManagement.ThreadManagementService
    >;
    /**
     * MM-1919: one `t3 machine exec` stream, on its socket, from the CLI of this machine. It never
     * fails: a refusal ends the stream with an `error` frame.
     */
    readonly stream: (
      client: ExecSocket,
    ) => Effect.Effect<
      void,
      never,
      | Scope.Scope
      | McpInvocationContext.McpInvocationContext
      | ThreadManagement.ThreadManagementService
    >;
  }
>()("t3/fork/machineMap/MachineExec") {}

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
const unreachable = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const WAITING_MESSAGE =
  "The run waits for an approver on kitshn. Tell the user, and send the same call again once they approved it.";

/** The text, cut at `MACHINE_EXEC_MAX_OUTPUT_BYTES` bytes with a marker. */
const truncated = (text: string) => {
  const bytes = Buffer.from(text);
  return bytes.byteLength <= MACHINE_EXEC_MAX_OUTPUT_BYTES
    ? { text, truncated: false }
    : {
        text: `${bytes.subarray(0, MACHINE_EXEC_MAX_OUTPUT_BYTES).toString()}${TRUNCATED_MARKER}`,
        truncated: true,
      };
};

/**
 * The exit code in the error text of `exec.run`, or null when the text names none. Known limit:
 * the stream op names its exit code only in this text. Revisit when `exec.run` ends with a code.
 */
export const exitCodeOf = (stderr: string): number | null => {
  const at = stderr.lastIndexOf(EXITED_WITH);
  if (at < 0) return null;
  const code = Number.parseInt(stderr.slice(at + EXITED_WITH.length), 10);
  return Number.isSafeInteger(code) ? code : null;
};

/** What one `kitshn run` call ended with. */
export type RunEnd =
  | { readonly _tag: "exited"; readonly exitCode: number; readonly stderr: string }
  | { readonly _tag: "timedOut" }
  | { readonly _tag: "waiting"; readonly askId: string }
  | { readonly _tag: "refused"; readonly message: string };

/**
 * Classifies one finished `kitshn run` call: exit 0 is success; exit 3 with a `/ask/` link is a
 * pending Ask; a stderr line prefixed with `kitshn:` (other than a legacy non-zero exit message)
 * is a kitshn refusal/failure; any other non-zero exit is the remote command's own exit code.
 */
export const endOf = (output: KitshnCli.KitshnCliOutput): RunEnd => {
  if (output.exitCode === 0) return { _tag: "exited", exitCode: 0, stderr: output.stderr };
  if (output.exitCode === KitshnCli.ASKED_EXIT_CODE) {
    const askId = KitshnCli.askIdOf(output.stderr);
    if (askId !== null) return { _tag: "waiting", askId };
  }
  const legacyExit = exitCodeOf(output.stderr);
  if (legacyExit !== null) return { _tag: "exited", exitCode: legacyExit, stderr: "" };
  const last = KitshnCli.lastLine(output.stderr);
  if (last?.startsWith("kitshn:")) return { _tag: "refused", message: last };
  return { _tag: "exited", exitCode: output.exitCode, stderr: output.stderr };
};

/** The `exec.run` input for a shell command on the target. */
const shellInput = (input: {
  readonly cardId: string;
  readonly command: string;
  readonly cwd?: string | undefined;
}) => ({
  cardId: input.cardId,
  argv: ["sh", "-c", input.command],
  cwd: input.cwd ?? null,
  env: {},
});

/**
 * The `kitshn run` call for `t3 machine exec`: streams stdout over a Session and pipes `stdin`
 * directly on kitshn's stdin (passing `--no-stdin` when empty so the remote command gets no stdin).
 */
export const execRunCall = Effect.fn("MachineExec.execRunCall")(function* (input: {
  readonly cardId: string;
  readonly command: string;
  readonly cwd?: string | undefined;
  readonly stdin: string;
}) {
  const args = [
    "run",
    input.cardId,
    ...(input.cwd !== undefined ? ["--cwd", input.cwd] : []),
    ...(input.stdin === "" ? ["--no-stdin"] : []),
    "--",
    "sh",
    "-c",
    input.command,
  ];
  return { args, stdin: input.stdin } as const;
});

const make = Effect.gen(function* () {
  const provider = yield* KitshnProvider.KitshnProvider;
  const cli = yield* KitshnCli.KitshnCli;
  const kitshn = yield* KitshnConnection.KitshnConnection;

  /** The peer by machine id, card id or address; addresses ignore case. */
  const resolveTarget = Effect.fn("MachineExec.resolveTarget")(function* (machine: string) {
    const state = yield* provider.state.pipe(Stream.runHead);
    const peers = Option.isSome(state) ? state.value.peers : [];
    const wanted = machine.trim().toLowerCase();
    const peer = peers.find(
      (candidate) =>
        candidate.machineId === machine ||
        candidate.cardId === machine ||
        candidate.address.toLowerCase() === wanted,
    );
    if (peer === undefined) {
      return yield* denied(`No machine named "${machine}" is linked: ${NO_LINK}`);
    }
    return { id: peer.machineId, name: peer.address };
  });

  const waitForAsk = (input: Parameters<typeof awaitAsk>[0]) =>
    awaitAsk(input).pipe(
      Effect.provideService(KitshnConnection.KitshnConnection, kitshn),
      Effect.mapError((error) => unreachable(error.message)),
    );

  const callerClaim = Effect.gen(function* () {
    const caller = yield* requireMachineExecCaller();
    const threadId = caller.scope.thread?.threadId;
    return threadId === undefined ? KitshnCli.SHELL_CLAIM : KitshnCli.threadClaim(threadId);
  });

  /**
   * Runs the command on the other machine with `exec.run { wait: true }`.
   *
   * Known limit: the command runs with `sh -c`, so a Windows target does not run it. Revisit when
   * the peer list names the platform of a machine.
   */
  const exec: MachineExec["Service"]["exec"] = Effect.fn("MachineExec.exec")(function* (input) {
    const claim = yield* callerClaim;
    const target = yield* resolveTarget(input.machine);
    const timeoutMs = Math.min(
      (input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
      MAX_WAIT_TIMEOUT_MS,
    );
    const deadlineMs = (yield* Clock.currentTimeMillis) + timeoutMs;
    const call = Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis;
      const answer = yield* kitshn
        .request({
          type: "call-op",
          op: "exec.run",
          input: { ...shellInput({ ...input, cardId: target.id }), wait: true, timeoutMs },
          ...claim,
        })
        .pipe(Effect.result);
      const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAt);
      return { answer, durationMs };
    });

    let { answer, durationMs } = yield* call;
    if (answer._tag === "Failure" && answer.failure.askId !== undefined) {
      const askId = answer.failure.askId;
      const outcome = yield* waitForAsk({ askId, claim, deadlineMs });
      if (outcome._tag === "closed") return yield* denied(outcome.message);
      if (outcome._tag === "pending") {
        return {
          machine: target.name,
          outcome: "waiting",
          proposalId: askId,
          message: WAITING_MESSAGE,
        } satisfies MachineExecResult;
      }
      ({ answer, durationMs } = yield* call);
    }
    if (answer._tag === "Failure") {
      const { failure } = answer;
      if (failure.askId !== undefined) {
        return {
          machine: target.name,
          outcome: "waiting",
          proposalId: failure.askId,
          message: WAITING_MESSAGE,
        } satisfies MachineExecResult;
      }
      // kitshn stops the command at `timeoutMs` and names no code for it.
      if (durationMs >= timeoutMs) {
        return {
          machine: target.name,
          outcome: "timedOut",
          exitCode: null,
          signal: null,
          stdout: "",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          durationMs,
        } satisfies MachineExecResult;
      }
      return yield* denied(failure.message);
    }
    const output = yield* decodeExecRunDoneOutput(answer.success).pipe(
      Effect.mapError(() => unreachable("kitshn answered exec.run with an unknown shape.")),
    );
    const stdout = truncated(output.stdout);
    const stderr = truncated(output.stderr);
    return {
      machine: target.name,
      outcome: "exited",
      exitCode: output.exitCode,
      signal: output.signal,
      stdout: stdout.text,
      stderr: stderr.text,
      // kitshn names one cut for both streams.
      stdoutTruncated: stdout.truncated || output.truncated,
      stderrTruncated: stderr.truncated || output.truncated,
      durationMs,
    } satisfies MachineExecResult;
  });

  /** One `kitshn run` call as `claim`, with its stdout to `onStdout` as it comes. */
  const runStream = Effect.fn("MachineExec.runStream")(function* (
    claim: KitshnCli.Claim,
    input: {
      readonly cardId: string;
      readonly command: string;
      readonly cwd?: string | undefined;
      readonly stdin: string;
      readonly timeoutSeconds: number;
    },
    onStdout: (chunk: Uint8Array) => void,
  ) {
    const call = yield* execRunCall(input);
    return yield* cli
      .run(call.args, claim, {
        timeout: Duration.seconds(input.timeoutSeconds),
        onStdout,
        ...(call.stdin === "" ? {} : { stdin: call.stdin }),
      })
      .pipe(
        Effect.map(endOf),
        Effect.catchTags({
          KitshnCliError: (error) =>
            error.reason === "timed_out"
              ? Effect.succeed<RunEnd>({ _tag: "timedOut" })
              : Effect.fail(unreachable(error.message)),
          KitshnRequestError: (error) => Effect.fail(unreachable(error.message)),
        }),
      );
  });

  /**
   * The stdin of the CLI up to its `eof`. Known limit: `exec.run` takes stdin as one UTF-8 text,
   * so the command starts after the CLI's stdin ended, and binary input does not pass. Revisit
   * when `exec.run` streams stdin.
   */
  const readStdin = Effect.fn("MachineExec.readStdin")(function* (client: ExecSocket) {
    const chunks: Array<Uint8Array> = [];
    let bytes = 0;
    while (true) {
      for (const raw of yield* client.pull) {
        const frame = readFrame(raw);
        if (frame._tag === "message" && frame.message.type === "eof") {
          return new TextDecoder().decode(Buffer.concat(chunks));
        }
        if (frame._tag !== "data" || frame.channel !== MachineExecStreamChannel.stdin) continue;
        bytes += frame.bytes.byteLength;
        if (bytes > MAX_STDIN_BYTES) {
          return yield* denied(`t3 machine exec passes at most ${MAX_STDIN_BYTES} bytes of stdin.`);
        }
        chunks.push(frame.bytes);
      }
    }
  });

  /** MM-1919: relays the output of one `t3 machine exec` run to the CLI. */
  const stream: MachineExec["Service"]["stream"] = Effect.fn("MachineExec.stream")(
    function* (client) {
      const [head] = yield* client.pull;
      const frame = head === undefined ? undefined : readFrame(head);
      if (frame?._tag !== "message" || frame.message.type !== "start") {
        return yield* client.message({
          type: "error",
          message: "A machine exec stream starts with a start frame.",
        });
      }
      const begin = frame.message;
      // The CLI counts a silent stream as lost, so this end pings while the command runs.
      yield* client
        .message({ type: "ping" })
        .pipe(Effect.delay(PING_INTERVAL), Effect.forever, Effect.ignore, Effect.forkScoped);
      const claim = yield* callerClaim;
      const target = yield* resolveTarget(begin.machine);
      const stdin = yield* readStdin(client);
      const timeoutSeconds = Math.min(
        begin.timeoutSeconds ?? STREAM_TIMEOUT_SECONDS,
        STREAM_TIMEOUT_SECONDS,
      );
      const deadlineMs = (yield* Clock.currentTimeMillis) + timeoutSeconds * 1000;
      const chunks = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const relay = yield* Stream.fromQueue(chunks).pipe(
        Stream.runForEach((chunk) =>
          client.send(dataFrame(MachineExecStreamChannel.stdout, chunk)),
        ),
        Effect.forkScoped,
      );
      const run = runStream(
        claim,
        { cardId: target.id, command: begin.command, cwd: begin.cwd, stdin, timeoutSeconds },
        (chunk) => {
          Queue.offerUnsafe(chunks, chunk);
        },
      );
      let end = yield* run;
      if (end._tag === "waiting") {
        yield* client.message({ type: "waiting", proposalId: end.askId });
        const outcome = yield* waitForAsk({ askId: end.askId, claim, deadlineMs });
        end =
          outcome._tag === "approved"
            ? yield* run
            : {
                _tag: "refused",
                message:
                  outcome._tag === "closed"
                    ? outcome.message
                    : "The run still waits for an approver on kitshn. Run it again once approved.",
              };
      }
      // The output that came before the end goes out before the last frame.
      Queue.endUnsafe(chunks);
      yield* Fiber.join(relay);
      switch (end._tag) {
        case "refused":
          return yield* client.message({ type: "error", message: end.message });
        case "waiting":
          return yield* client.message({
            type: "error",
            message: "The run waits for an approver on kitshn. Run it again once approved.",
          });
        case "timedOut":
          return yield* client.message({ type: "exit", outcome: "timedOut", exitCode: null });
        case "exited":
          if (end.stderr !== "") {
            yield* client.send(
              dataFrame(MachineExecStreamChannel.stderr, new TextEncoder().encode(end.stderr)),
            );
          }
          return yield* client.message({
            type: "exit",
            outcome: "exited",
            exitCode: end.exitCode,
          });
      }
    },
    (effect, client) =>
      effect.pipe(
        Effect.catch((error) =>
          client.message({ type: "error", message: error.message }).pipe(Effect.ignore),
        ),
        Effect.ensuring(client.close),
      ),
  );

  return MachineExec.of({ exec, stream });
});

export const layer = Layer.effect(MachineExec, make);
