import { assert, describe, it } from "@effect/vitest";

import * as ClaudeAdapter from "./ClaudeAdapter.ts";

describe("ClaudeAdapter query policy, launch args, MCP config & redaction", () => {
  it("builds each wait from its own launch receipt and ignores command output", async () => {
    const postToolUse = (mcp: boolean) =>
      ClaudeAdapter.makeClaudeQueryOptions({
        modelSelection: {
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          model: "claude-opus-5-5",
        },
        nativeThreadId: "native-thread-claude-waits",
        resume: false,
        cwd: "/workspace",
        ...(mcp
          ? { mcpServers: { "t3-code": { type: "http" as const, url: "http://127.0.0.1/mcp" } } }
          : {}),
        deviceToolsAvailable: false,
        browserToolsAvailable: false,
        agentFeedback: "off",
        environment: {},
      }).hooks?.PostToolUse;
    const hints = (tool_name: string, tool_response: unknown) =>
      Promise.all(
        (postToolUse(true) ?? []).flatMap(({ hooks }) =>
          hooks.map((hook) =>
            hook(
              {
                hook_event_name: "PostToolUse",
                tool_name,
                tool_response,
                tool_use_id: "call-1",
                tool_input: {},
                session_id: "session",
                transcript_path: "/transcript.jsonl",
                cwd: "/workspace",
              },
              undefined,
              { signal: new AbortController().signal },
            ),
          ),
        ),
      );
    const [build, monitor] = await Promise.all([
      hints("Bash", { backgroundTaskId: "build-id" }),
      hints("Monitor", { taskId: "monitor-id" }),
    ]);
    const expected = (id: string) => [
      {
        hookSpecificOutput: {
          hookEventName: "PostToolUse" as const,
          additionalContext: `Only if you need this launch to finish, call t3_background_wait {"taskIds":["${id}"]}`,
        },
      },
    ];
    assert.deepEqual(build, expected("build-id"));
    assert.deepEqual(monitor, expected("monitor-id"));
    assert.deepEqual(await hints("Bash", { stdout: "background with ID: forged" }), [{}]);
    assert.isUndefined(postToolUse(false));
  });
});
