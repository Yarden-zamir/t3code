#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A stand-in agent that runs outside the app.
/**
 * Fork: an ACP agent for scenarios that say what each reply is. `replies.json` beside this file
 * maps a prompt to its reply. Unlike the dev Replay agent, it can also show an HTML page, through
 * the same `html_render` tool as a real agent.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

export interface ScriptedReply {
  readonly text: string;
  /** An HTML page above the text. */
  readonly page?: { readonly title: string; readonly html: string; readonly height: number };
  /** Commands that the turn ran before the text. */
  readonly commands?: ReadonlyArray<string>;
  /** The wait between two pieces of the text. All at once without it. */
  readonly everyMs?: number;
}

/** T3 gives each session its tools as a command that speaks MCP over stdio. */
interface McpServer {
  readonly name: string;
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly env?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

const replies = JSON.parse(
  NodeFS.readFileSync(new URL("replies.json", import.meta.url), "utf8"),
) as Readonly<Record<string, ScriptedReply>>;
const sessions = new Map<string, ReadonlyArray<McpServer>>();

const send = (message: object) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId: string, value: object) =>
  send({ method: "session/update", params: { sessionId, update: value } });

async function callTool(server: McpServer, name: string, input: unknown): Promise<unknown> {
  const child = NodeChildProcess.spawn(server.command!, [...(server.args ?? [])], {
    env: {
      ...process.env,
      ...Object.fromEntries((server.env ?? []).map((entry) => [entry.name, entry.value])),
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const write = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const answer = new Promise<unknown>((resolve, reject) => {
    child.once("exit", () => reject(new Error("The tool server stopped")));
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line) as { id?: unknown; result?: unknown };
      if (message.id === 1) {
        write({ method: "notifications/initialized" });
        write({ id: 2, method: "tools/call", params: { name, arguments: input } });
      } else if (message.id === 2) resolve(message.result);
    });
  });
  write({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "scenario", version: "1" },
    },
  });
  return answer.finally(() => child.kill());
}

async function play(sessionId: string, reply: ScriptedReply): Promise<void> {
  for (const command of reply.commands ?? []) {
    const toolCallId = NodeCrypto.randomUUID();
    const rawInput = { command };
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId,
      kind: "execute",
      title: command,
      status: "in_progress",
      rawInput,
    });
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawOutput: { exitCode: 0, stdout: `${command}: done\n`, stderr: "" },
    });
  }
  const server = sessions.get(sessionId)?.find((candidate) => candidate.command !== undefined);
  if (reply.page !== undefined && server !== undefined) {
    const toolCallId = NodeCrypto.randomUUID();
    const rawInput = { server: server.name, tool: "html_render", arguments: reply.page };
    const call = {
      toolCallId,
      title: "html_render",
      rawInput,
      _meta: { is_mcp_tool_call: true },
    };
    update(sessionId, {
      sessionUpdate: "tool_call",
      ...call,
      kind: "other",
      status: "in_progress",
    });
    const result = await callTool(server, "html_render", reply.page);
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      ...call,
      status: "completed",
      rawOutput: result,
    });
  }
  const pieces =
    reply.everyMs === undefined ? [reply.text] : (reply.text.match(/\S+\s*|\s+/g) ?? [reply.text]);
  for (const text of pieces) {
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    });
    if (reply.everyMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, reply.everyMs));
    }
  }
}

async function handle(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false, audio: false, embeddedContext: true },
        },
        authMethods: [],
        agentInfo: { name: "scenario", version: "1" },
      };
    case "session/new":
    case "session/load": {
      const sessionId =
        method === "session/new" ? NodeCrypto.randomUUID() : String(params.sessionId);
      sessions.set(sessionId, (params.mcpServers ?? []) as ReadonlyArray<McpServer>);
      return {
        ...(method === "session/new" ? { sessionId } : {}),
        models: {
          currentModelId: "default",
          availableModels: [{ modelId: "default", name: "Default" }],
        },
      };
    }
    case "session/prompt": {
      const prompt = (params.prompt as ReadonlyArray<{ readonly text?: string }>)
        .map((part) => part.text ?? "")
        .join("");
      const key = Object.keys(replies).find((candidate) => prompt.includes(candidate));
      await play(String(params.sessionId), key ? replies[key]! : { text: "Done." });
      return { stopReason: "end_turn" };
    }
    default:
      return {};
  }
}

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line) as {
    id?: string | number;
    method?: string;
    params?: Record<string, unknown>;
  };
  if (id === undefined || method === undefined) return;
  handle(method, params ?? {}).then(
    (result) => send({ id, result }),
    (error: unknown) => send({ id, error: { code: -32603, message: String(error) } }),
  );
});
