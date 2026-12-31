import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatThreadV2Link } from "@t3tools/shared/threadAddress";
import { formatThreadLink, parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import { describe, expect, it } from "vite-plus/test";

import { linkedIds } from "./linkedIds.ts";

describe("linkedIds", () => {
  it.each([
    ["msg-1", ["msg-1", null]],
    ["message:mcp:client%3A1", ["message:mcp:client%3A1", "message:mcp:client:1"]],
    ["message%3Amcp%3Aclient%253A1", ["message:mcp:client%3A1", "message%3Amcp%3Aclient%253A1"]],
    ["100%", ["100%", null]],
  ])("reads %s", (part, ids) => {
    expect(linkedIds(part)).toEqual(ids);
  });

  it("reads a delegated thread back from a copied link and from an encoded one", () => {
    const ref = {
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread:delegated-task:command%3Amcp%3A1%3Adelegate-task"),
    };
    for (const link of [formatThreadLink(ref).slice(1, -1), formatThreadV2Link(ref)]) {
      expect(linkedIds(parseThreadLinkHref(link)!.threadId)[0]).toBe(ref.threadId);
    }
  });
});
