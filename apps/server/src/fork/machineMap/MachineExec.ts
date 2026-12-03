/**
 * Fork: `machine_exec` (MM-1908) and `t3 machine exec` (MM-1919) as `kitshn op exec.run`, run as
 * the calling thread. Known limits of exec.run: merged output, no stdin, the exit code only in an
 * error text, and an approved Ask does not run by itself. Revisit when exec.run gives these.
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
import * as KitshnCli from "../kitshn/KitshnCli.ts";
import * as KitshnProvider from "../kitshn/KitshnProvider.ts";
import { requireMachineExecCaller } from "./machineCallerAccess.ts";
import { NO_LINK } from "./machineAccess.ts";
import { dataFrame, type ExecSocket, PING_INTERVAL, readFrame } from "./machineExecStream.ts";

const DEFAULT_TIMEOUT_SECONDS = 30;
/** kitshn ends a machine op after 10 minutes (MACHINE_CALL_TIMEOUT_MS of the kitshn Worker). */
const STREAM_TIMEOUT_SECONDS = 600;
const TRUNCATED_MARKER = `\n[output truncated at ${MACHINE_EXEC_MAX_OUTPUT_BYTES} bytes]`;
/** The subject of a caller without a thread, such as the CLI of the local user. */
const SHELL_SUBJECT = "shell";
/** The error text of `exec.run` for a non-zero exit: "the command exited with <code>". */
const EXITED_WITH = "exited with ";
const ASK_PATH = "/ask/";
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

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

/** The exit code in the error text of `exec.run`, or null when the text names none. */
export const exitCodeOf = (stderr: string): number | null => {
  const at = stderr.lastIndexOf(EXITED_WITH);
  if (at < 0) return null;
  const code = Number.parseInt(stderr.slice(at + EXITED_WITH.length), 10);
  return Number.isSafeInteger(code) ? code : null;
};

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

/** What one `kitshn op exec.run` call ended with. */
type RunEnd =
  | { readonly _tag: "exited"; readonly exitCode: number }
  | { readonly _tag: "timedOut" }
  | { readonly _tag: "waiting"; readonly askId: string }
  | { readonly _tag: "refused"; readonly message: string };

const endOf = (output: KitshnCli.KitshnCliOutput): RunEnd => {
  if (output.exitCode === 0) return { _tag: "exited", exitCode: 0 };
  if (output.exitCode === KitshnCli.ASKED_EXIT_CODE) {
    return { _tag: "waiting", askId: askIdOf(output.stderr) ?? "unknown" };
  }
  const exitCode = exitCodeOf(output.stderr);
  return exitCode === null
    ? {
        _tag: "refused",
        message: KitshnCli.lastLine(output.stderr) ?? `kitshn exited with ${output.exitCode}.`,
      }
    : { _tag: "exited", exitCode };
};

const make = Effect.gen(function* () {
  const provider = yield* KitshnProvider.KitshnProvider;
  const cli = yield* KitshnCli.KitshnCli;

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

  /**
   * Runs the command on the other machine as the caller's thread.
   *
   * Known limit: the command runs with `sh -c`, so a Windows target does not run it. Revisit when
   * the peer list names the platform of a machine.
   */
  const run = Effect.fn("MachineExec.run")(function* (
    input: {
      readonly machine: string;
      readonly command: string;
      readonly cwd?: string | undefined;
      readonly timeoutSeconds: number;
    },
    onStdout?: (chunk: Uint8Array) => void,
  ) {
    const caller = yield* requireMachineExecCaller();
    const target = yield* resolveTarget(input.machine);
    const threadId = caller.scope.thread?.threadId;
    const subject = threadId === undefined ? SHELL_SUBJECT : KitshnCli.threadSubject(threadId);
    const opInput = yield* encodeJson({
      cardId: target.id,
      argv: ["sh", "-c", input.command],
      cwd: input.cwd ?? null,
      env: {},
    }).pipe(Effect.orDie);
    const startedAt = yield* Clock.currentTimeMillis;
    const output = yield* cli
      .run(["op", "exec.run", opInput], subject, {
        timeout: Duration.seconds(input.timeoutSeconds),
        ...(onStdout === undefined ? {} : { onStdout }),
      })
      .pipe(
        Effect.map((result) => ({ end: endOf(result), stdout: result.stdout })),
        Effect.catchTags({
          KitshnCliError: (error) =>
            error.reason === "timed_out"
              ? Effect.succeed({ end: { _tag: "timedOut" } as RunEnd, stdout: "" })
              : Effect.fail(unreachable(error.message)),
          KitshnRequestError: (error) => Effect.fail(unreachable(error.message)),
        }),
      );
    const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAt);
    return { target, durationMs, ...output };
  });

  const exec: MachineExec["Service"]["exec"] = Effect.fn("MachineExec.exec")(function* (input) {
    const { target, end, stdout, durationMs } = yield* run({
      machine: input.machine,
      command: input.command,
      cwd: input.cwd,
      timeoutSeconds: input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
    });
    switch (end._tag) {
      case "refused":
        return yield* denied(end.message);
      case "waiting":
        return {
          machine: target.name,
          outcome: "waiting",
          proposalId: end.askId,
          message:
            "The run waits for an approver on kitshn. Tell the user, and send it again once they approved it: kitshn does not run it by itself.",
        } satisfies MachineExecResult;
      case "timedOut":
      case "exited": {
        const output = truncated(stdout);
        return {
          machine: target.name,
          outcome: end._tag,
          exitCode: end._tag === "exited" ? end.exitCode : null,
          signal: null,
          stdout: output.text,
          stderr: "",
          stdoutTruncated: output.truncated,
          stderrTruncated: false,
          durationMs,
        } satisfies MachineExecResult;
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
      const chunks = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const relay = yield* Stream.fromQueue(chunks).pipe(
        Stream.runForEach((chunk) =>
          client.send(dataFrame(MachineExecStreamChannel.stdout, chunk)),
        ),
        Effect.forkScoped,
      );
      const ran = yield* run(
        {
          machine: begin.machine,
          command: begin.command,
          cwd: begin.cwd,
          timeoutSeconds: Math.min(
            begin.timeoutSeconds ?? STREAM_TIMEOUT_SECONDS,
            STREAM_TIMEOUT_SECONDS,
          ),
        },
        (chunk) => {
          Queue.offerUnsafe(chunks, chunk);
        },
      );
      // The output that came before the end goes out before the last frame.
      Queue.endUnsafe(chunks);
      yield* Fiber.join(relay);
      switch (ran.end._tag) {
        case "refused":
          return yield* client.message({ type: "error", message: ran.end.message });
        case "waiting":
          yield* client.message({ type: "waiting", proposalId: ran.end.askId });
          return yield* client.message({
            type: "error",
            message: "The run waits for an approver on kitshn. Run it again once approved.",
          });
        case "timedOut":
          return yield* client.message({ type: "exit", outcome: "timedOut", exitCode: null });
        case "exited":
          return yield* client.message({
            type: "exit",
            outcome: "exited",
            exitCode: ran.end.exitCode,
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
