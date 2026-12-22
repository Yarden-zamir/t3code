import type { McpServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { configOf, draftOf, draftProblem } from "./mcpServerForm.logic";

describe("MCP server form", () => {
  it("keeps a registered OAuth client's callback port and scopes, and refuses a low port", () => {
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
    const draft = draftOf("gmail", withClient.transport);
    expect(configOf(draft, withClient)).toEqual(withClient);
    expect(
      draftProblem({ ...draft, oauth: { ...draft.oauth, callbackPort: "80" } }, new Set()),
    ).toMatchObject({ field: "callbackPort", reason: "invalid" });
  });
});
