import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { describe, expect, it } from "vite-plus/test";
import { draftConfig, draftOf, draftProblem } from "./mcpServerForm.ts";

describe("MCP server form", () => {
  it("saves a registered OAuth client, keeping its saved secret", () => {
    const withClient: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://gmailmcp.googleapis.com/mcp/v1",
        headers: [],
        oauth: {
          clientId: "1234.apps.googleusercontent.com",
          callbackPort: 3118,
          scopes: "gmail.readonly",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    };
    expect(draftConfig(draftOf("gmail", withClient.transport), withClient)).toEqual(withClient);
    const cleared = draftOf("gmail", withClient.transport);
    expect(
      draftProblem({ ...cleared, oauth: { ...cleared.oauth, callbackPort: "80" } }, new Set()),
    ).toMatchObject({ field: "callbackPort", reason: "invalid" });
    expect(
      draftConfig({ ...cleared, oauth: { ...cleared.oauth, manual: false } }).transport,
    ).not.toHaveProperty("oauth");
  });
});
