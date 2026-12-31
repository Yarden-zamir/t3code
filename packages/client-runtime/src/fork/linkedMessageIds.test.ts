import { describe, expect, it } from "vite-plus/test";

import { linkedMessageIds } from "./linkedMessageIds.ts";

describe("linkedMessageIds", () => {
  it.each([
    ["msg-1", ["msg-1", null]],
    ["message:mcp:client%3A1", ["message:mcp:client%3A1", "message:mcp:client:1"]],
    ["message%3Amcp%3Aclient%253A1", ["message:mcp:client%3A1", "message%3Amcp%3Aclient%253A1"]],
    ["100%", ["100%", null]],
  ])("reads %s", (fragment, ids) => {
    expect(linkedMessageIds(fragment)).toEqual(ids);
  });
});
