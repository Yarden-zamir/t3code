import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as AgentMcpServers from "./AgentMcpServers.ts";
import { parseClaudeJson, parseCodexToml } from "./AgentMcpServers.ts";

it("brings references along and leaves written secrets for the user", () => {
  const [server] = parseClaudeJson(
    JSON.stringify({
      mcpServers: {
        tracker: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: {
            Authorization: "Bearer sk-live-123",
            "X-Team": "${TEAM_ID}",
            "X-Key": "${KEY:-sk-live-456}",
          },
        },
      },
    }),
  );
  assert.deepStrictEqual(server?.transport, {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [
      { name: "Authorization", value: "", sensitive: true },
      { name: "X-Team", value: "${TEAM_ID}", sensitive: false },
      { name: "X-Key", value: "", sensitive: true },
    ],
  });
  assert.deepStrictEqual(server?.valuesToEnter, ["Authorization header", "X-Key header"]);
});

it("keeps an imported server's sign-in settings, but not a written client secret", () => {
  const servers = parseClaudeJson(
    JSON.stringify({
      mcpServers: {
        slack: { type: "http", url: "https://mcp.slack.com/mcp", oauth: { callbackPort: 3118 } },
        gmail: {
          type: "http",
          url: "https://gmail.example/mcp",
          oauth: {
            clientId: "gmail-app",
            clientSecret: "written-secret",
            callbackPort: 80,
            scopes: "mail.read",
            authServerMetadataUrl: "https://auth.example/.well-known/openid-configuration",
          },
        },
        docs: {
          type: "http",
          url: "https://docs.example/mcp",
          oauth: { clientId: "docs-app", clientSecret: "${DOCS_SECRET}" },
        },
        invalid: { type: "http", url: "https://invalid.example/mcp", oauth: "invalid" },
        // A secret without its client has nowhere to go.
        orphan: {
          type: "http",
          url: "https://orphan.example/mcp",
          oauth: { clientSecret: "${ORPHAN_SECRET}", issuer: "https://auth.example" },
        },
      },
    }),
  );
  assert.deepStrictEqual(
    servers.map(({ name, transport, dropped }) => ({
      name,
      oauth: transport?.type === "http" ? transport.oauth : undefined,
      dropped,
    })),
    [
      { name: "slack", oauth: { callbackPort: 3118 }, dropped: [] },
      {
        name: "gmail",
        oauth: { clientId: "gmail-app", scopes: "mail.read" },
        dropped: ["oauth.clientSecret", "oauth.callbackPort", "oauth.authServerMetadataUrl"],
      },
      {
        name: "docs",
        oauth: {
          clientId: "docs-app",
          clientSecret: { value: "${DOCS_SECRET}", sensitive: false },
        },
        dropped: [],
      },
      { name: "invalid", oauth: undefined, dropped: ["oauth"] },
      { name: "orphan", oauth: undefined, dropped: ["oauth.clientSecret", "oauth.issuer"] },
    ],
  );
});

it("reads Codex's passed-through variables and bearer token as references", () => {
  const servers = parseCodexToml(`
[mcp_servers.notes]
command = "notes-mcp"
args = ["--stdio"]
env_vars = ["NOTES_HOME", "NOTES_TEAM"]
cwd = "/srv"

[mcp_servers.notes.env]
NOTES_TEAM = "\${TEAM}"

[mcp_servers.tracker]
url = "https://tracker.example/mcp"
bearer_token_env_var = "TRACKER_TOKEN"
enabled = false
`);
  assert.deepStrictEqual(
    servers.map(({ name, transport, dropped, disabled }) => ({
      name,
      transport,
      dropped,
      disabled,
    })),
    [
      {
        name: "notes",
        transport: {
          type: "stdio",
          command: "notes-mcp",
          args: ["--stdio"],
          // The value written out wins over the one passed through; an unset one is skipped.
          env: [
            { name: "NOTES_TEAM", value: "${TEAM}", sensitive: false },
            { name: "NOTES_HOME", value: "${NOTES_HOME:-}", sensitive: false },
          ],
        },
        dropped: ["cwd"],
        disabled: false,
      },
      {
        name: "tracker",
        transport: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: [{ name: "Authorization", value: "Bearer ${TRACKER_TOKEN}", sensitive: false }],
        },
        dropped: [],
        disabled: true,
      },
    ],
  );
});

it.effect("lists a server several agents share once, with each file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const notes = { command: "notes-mcp", args: [] };
    const chat = (callbackPort: number) => ({
      type: "http",
      url: "https://chat.example/mcp",
      oauth: { callbackPort },
    });
    yield* fs.writeFileString(
      path.join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: { notes, chat: chat(3118), old: { type: "sse", url: "https://old.example" } },
      }),
    );
    yield* fs.makeDirectory(path.join(home, ".cursor"));
    // Cursor allows comments. Its chat signs in with another redirect, so it is another server.
    yield* fs.writeFileString(
      path.join(home, ".cursor", "mcp.json"),
      `{ // mine\n "mcpServers": ${JSON.stringify({ notes, chat: chat(3119) })} }`,
    );
    const agentServers = yield* AgentMcpServers.AgentMcpServers;
    const { servers } = yield* agentServers.list.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, {}),
    );
    assert.deepStrictEqual(
      servers.map(({ name, unsupported, sources }) => ({ name, unsupported, sources })),
      [
        {
          name: "notes",
          unsupported: undefined,
          sources: [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
            {
              agent: "Grok Build",
              driver: ProviderDriverKind.make("cursor"),
              file: "~/.cursor/mcp.json",
            },
          ],
        },
        {
          name: "chat",
          unsupported: undefined,
          sources: [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
          ],
        },
        {
          name: "old",
          unsupported: "sse",
          sources: [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
          ],
        },
        {
          name: "chat",
          unsupported: undefined,
          sources: [
            {
              agent: "Grok Build",
              driver: ProviderDriverKind.make("cursor"),
              file: "~/.cursor/mcp.json",
            },
          ],
        },
      ],
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(AgentMcpServers.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);
