import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as KitshnCli from "../kitshn/KitshnCli.ts";
import * as KitshnConnection from "../kitshn/KitshnConnection.ts";
import * as KitshnProvider from "../kitshn/KitshnProvider.ts";
import { MACHINE_MCP_CAPABILITIES } from "./machineAccess.ts";
import { MachineExec, endOf, execRunCall, exitCodeOf, layer } from "./MachineExec.ts";

// Legacy `exec.run` stderr: "the command exited with <code>".
describe("exec.run output", () => {
  it("reads the exit code of a failed command, and none from another error", () => {
    expect(exitCodeOf("kitshn: exec.run: the command exited with 2\n")).toBe(2);
    expect(exitCodeOf("kitshn: exec.run: the visitor holds less than control (forbidden).")).toBe(
      null,
    );
  });

  it("classifies kitshn run exits: zero, non-zero remote exit, Ask, and kitshn refusal", () => {
    expect(endOf({ exitCode: 0, stdout: "ok\n", stderr: "" })).toEqual({
      _tag: "exited",
      exitCode: 0,
      stderr: "",
    });
    expect(endOf({ exitCode: 2, stdout: "", stderr: "grep: no match\n" })).toEqual({
      _tag: "exited",
      exitCode: 2,
      stderr: "grep: no match\n",
    });
    expect(
      endOf({
        exitCode: KitshnCli.ASKED_EXIT_CODE,
        stdout: "",
        stderr:
          "kitshn: exec.run waits for approval. Approve it here: https://kit.example.com/ask/ask%201\n",
      }),
    ).toEqual({ _tag: "waiting", askId: "ask 1" });
    // Exit 3 without a `/ask/` link is the remote command exiting 3, not a broken Ask.
    expect(
      endOf({ exitCode: KitshnCli.ASKED_EXIT_CODE, stdout: "", stderr: "command failed\n" }),
    ).toEqual({
      _tag: "exited",
      exitCode: 3,
      stderr: "command failed\n",
    });
    expect(
      endOf({
        exitCode: 1,
        stdout: "",
        stderr: "kitshn: exec.run: the visitor holds less than control (forbidden).\n",
      }),
    ).toEqual({
      _tag: "refused",
      message: "kitshn: exec.run: the visitor holds less than control (forbidden).",
    });
    expect(
      endOf({ exitCode: 1, stdout: "", stderr: "kitshn: exec.run: the command exited with 7\n" }),
    ).toEqual({ _tag: "exited", exitCode: 7, stderr: "" });
  });
});

describe("exec.run call", () => {
  it.effect(
    "uses kitshn run with raw stdin piped (never in argv), --no-stdin when empty, and --cwd",
    () =>
      Effect.gen(function* () {
        const stdin = "x".repeat(200 * 1024);
        const call = yield* execRunCall({ cardId: "place-b", command: "cat", cwd: "/tmp", stdin });
        expect(call.args).toEqual(["run", "place-b", "--cwd", "/tmp", "--", "sh", "-c", "cat"]);
        expect(call.stdin).toBe(stdin);

        const bare = yield* execRunCall({ cardId: "place-b", command: "true", stdin: "" });
        expect(bare.args).toEqual(["run", "place-b", "--no-stdin", "--", "sh", "-c", "true"]);
        expect(bare.stdin).toBe("");
      }),
  );
});

describe("MachineExec.exec", () => {
  const runWithMock = (
    answer: unknown,
    input: { machine: string; command: string; cwd?: string; timeoutSeconds?: number },
  ) => {
    const requests: Array<unknown> = [];
    const env = layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(KitshnProvider.KitshnProvider, {
            state: Stream.succeed({
              status: "connected",
              peers: [
                {
                  cardId: "card-b",
                  machineId: "place-b",
                  address: "box.example.com",
                  kind: "t3-app",
                  level: "control",
                },
              ],
            } as unknown as KitshnProvider.KitshnProviderState),
          } as unknown as KitshnProvider.KitshnProvider["Service"]),
          Layer.succeed(KitshnConnection.KitshnConnection, {
            request: (req: unknown) => {
              requests.push(req);
              return Effect.succeed(answer);
            },
          } as unknown as KitshnConnection.KitshnConnection["Service"]),
          Layer.mock(KitshnCli.KitshnCli)({}),
        ),
      ),
    );
    return Effect.gen(function* () {
      const service = yield* MachineExec;
      const result = yield* service.exec(input);
      return { result, requests };
    }).pipe(
      Effect.provide(env),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        principal: "thread",
        requestNamespace: "local",
        capabilities: new Set(["orchestration", ...MACHINE_MCP_CAPABILITIES]),
        thread: { threadId: "t-1", environmentId: "env-1", providerInstanceId: "prov-1" },
      } as unknown as McpInvocationContext.McpInvocationContext["Service"]),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        getThreadShell: () =>
          Effect.succeed({
            id: "t-1",
            deletedAt: null,
            archivedAt: null,
            activeRunId: "run-1",
            providerInstanceId: "prov-1",
            runtimeMode: "full-access",
            interactionMode: "default",
            pendingBackgroundTasks: [],
          }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    );
  };

  it.effect("calls exec.run with wait: true and decodes Done output including signal", () =>
    Effect.gen(function* () {
      const normal = yield* runWithMock(
        {
          kind: "done",
          jobId: "job-1",
          exitCode: 0,
          signal: null,
          stdout: "hello\n",
          stderr: "",
          truncated: false,
        },
        { machine: "place-b", command: "echo hello", cwd: "/tmp", timeoutSeconds: 15 },
      );
      expect(normal.requests).toEqual([
        {
          type: "call-op",
          op: "exec.run",
          input: {
            cardId: "place-b",
            argv: ["sh", "-c", "echo hello"],
            cwd: "/tmp",
            env: {},
            wait: true,
            timeoutMs: 15_000,
          },
          subject: "thread-t-1",
          group: KitshnConnection.AGENTS_GROUP,
        },
      ]);
      expect(normal.result).toMatchObject({
        machine: "box.example.com",
        outcome: "exited",
        exitCode: 0,
        signal: null,
        stdout: "hello\n",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      });

      const killed = yield* runWithMock(
        {
          kind: "done",
          jobId: "job-2",
          exitCode: null,
          signal: "SIGTERM",
          stdout: "partial",
          stderr: "terminated",
          truncated: true,
        },
        { machine: "box.example.com", command: "sleep 60" },
      );
      expect(killed.result).toMatchObject({
        machine: "box.example.com",
        outcome: "exited",
        exitCode: null,
        signal: "SIGTERM",
        stdout: "partial",
        stderr: "terminated",
        stdoutTruncated: true,
        stderrTruncated: true,
      });
    }),
  );
});
