import type * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as PortScanner from "../../preview/PortScanner.ts";
import {
  ClaudeAgentSdkQueryRunner,
  type ClaudeAgentSdkBindings,
  type ClaudeAgentSdkQueryOpenInput,
  makeLayerQueryRunner,
} from "./ClaudeAdapter.ts";

const FORK_SESSION_ID = "11111111-1111-4111-8111-111111111111";

const sessionEntry = (uuid: string, parentUuid: string | null, message: unknown) => ({
  type: parentUuid === null ? "user" : "assistant",
  uuid,
  parentUuid,
  sessionId: FORK_SESSION_ID,
  cwd: "/repo",
  isSidechain: false,
  timestamp: "2026-10-01T00:00:00.000Z",
  message,
});

const writeClaudeSession = Effect.fnUntraced(function* (
  configDir: string,
  entries: ReadonlyArray<unknown> = [
    sessionEntry("aaaaaaaa-0000-4000-8000-000000000001", null, { role: "user", content: "hello" }),
    sessionEntry("aaaaaaaa-0000-4000-8000-000000000002", "aaaaaaaa-0000-4000-8000-000000000001", {
      role: "assistant",
      content: [{ type: "text", text: "hi" }],
    }),
  ],
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectDir = path.join(configDir, "projects", "-repo");
  yield* fileSystem.makeDirectory(projectDir, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(projectDir, `${FORK_SESSION_ID}.jsonl`),
    entries.map((line) => JSON.stringify(line)).join("\n"),
  );
  return projectDir;
});

const makeTestQueryRunner = (sdk: ClaudeAgentSdkBindings = {}) =>
  makeLayerQueryRunner(sdk).pipe(
    Layer.provide(PortScanner.layerTest),
    Layer.provide(Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const resumedMcpQueryInput = {
  threadId: ThreadId.make("thread-restart-registration"),
  providerSessionId: ProviderSessionId.make("session-restart-registration"),
  options: {
    resume: FORK_SESSION_ID,
    model: "claude-sonnet-4-6",
    tools: [],
    permissionMode: "default",
    mcpServers: {
      "t3-code": {
        type: "http",
        url: "http://localhost:3773/mcp",
        headers: { Authorization: "Bearer test-mcp-credential" },
      },
    },
  },
} satisfies ClaudeAgentSdkQueryOpenInput;

const steeredSession = (steers: ReadonlyArray<unknown>) => {
  const line = (index: number, fields: object) => ({
    uuid: `aaaaaaaa-0000-4000-8000-00000000000${index}`,
    parentUuid: index === 1 ? null : `aaaaaaaa-0000-4000-8000-00000000000${index - 1}`,
    sessionId: FORK_SESSION_ID,
    cwd: "/repo",
    isSidechain: false,
    timestamp: `2026-10-01T00:00:0${index}.000Z`,
    ...fields,
  });
  return [
    line(1, { type: "user", message: { role: "user", content: "Run the task" } }),
    line(2, {
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: "Working" }] },
    }),
    // Claude Code stores a message steered into a running turn as a queued_command attachment.
    ...steers.map((prompt, index) =>
      line(3 + index, {
        type: "attachment",
        attachment: {
          type: "queued_command",
          prompt,
          source_uuid: `bbbbbbbb-0000-4000-8000-00000000000${index + 1}`,
        },
      }),
    ),
    line(3 + steers.length, {
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] },
    }),
  ];
};

it.effect.each([
  {
    name: "steered messages as a user prompt",
    steers: ["do all of it", [{ type: "text", text: "and this too" }]],
    prompt: "do all of it\n\nand this too\n\nContinue from where you left off.",
    resumeEnv: {
      CLAUDE_CODE_RESUME_INTERRUPTED_TURN: undefined,
      CLAUDE_CODE_RESUME_REASON: undefined,
    },
  },
  {
    name: "no steered messages as the CLI's resume",
    steers: [],
    prompt: undefined,
    resumeEnv: {
      CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1",
      CLAUDE_CODE_RESUME_REASON: "user_resume",
    },
  },
])("resumes a stopped turn with $name", ({ steers, prompt, resumeEnv }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-steers-" });
    yield* writeClaudeSession(configDir, steeredSession(steers));
    const queryCalls: Array<Parameters<typeof ClaudeSdk.query>[0]> = [];
    const runner = yield* ClaudeAgentSdkQueryRunner.pipe(
      Effect.provide(
        makeTestQueryRunner({
          query: (input) => {
            queryCalls.push(input);
            return { close: () => {} } as unknown as ClaudeSdk.Query;
          },
        }),
      ),
    );
    const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
    const session = yield* runner.open({
      ...resumedMcpQueryInput,
      resume: true,
      options: { ...options, cwd: "/repo", env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } },
    });
    yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
    const opened = queryCalls[0]?.options;
    assert.equal(opened?.resumeSessionAt, "aaaaaaaa-0000-4000-8000-000000000002");
    assert.equal(session.resumePrompt, prompt);
    assert.deepEqual(
      {
        CLAUDE_CODE_RESUME_INTERRUPTED_TURN: opened?.env?.CLAUDE_CODE_RESUME_INTERRUPTED_TURN,
        CLAUDE_CODE_RESUME_REASON: opened?.env?.CLAUDE_CODE_RESUME_REASON,
      },
      resumeEnv,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
