import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { linkKnownThreadAddresses } from "./threadAddressLinks.ts";

const known = new Set([EnvironmentId.make("env-1")]);
const v2 = "t3-thread://v2/env-1/thread-1";

describe("linkKnownThreadAddresses", () => {
  it.each([
    ["see https://box.example/env-1/thread-1.", `see <${v2}>.`],
    ["t3code://threads/env-1/thread-1?message=msg-1", `<${v2}#msg-1>`],
    ["<https://box.example/env-1/thread-1#msg-1>", `<${v2}#msg-1>`],
    ["[the plan](https://box.example/env-1/thread-1)", `[the plan](<${v2}>)`],
    ["[https://box.example/env-1/thread-1](https://box.example/env-1/thread-1)", `<${v2}>`],
  ])("links %s", (markdown, linked) => {
    expect(linkKnownThreadAddresses(markdown, known)).toBe(linked);
  });

  it.each([
    "https://github.com/owner/repo and env-1",
    "https://box.example/env-2/thread-1 env-1",
    "https://box.example/env-1/thread-1?tab=files",
    "`https://box.example/env-1/thread-1`",
    "```\nhttps://box.example/env-1/thread-1\n```",
    "![shot](https://box.example/env-1/thread-1)",
  ])("leaves %s", (markdown) => {
    expect(linkKnownThreadAddresses(markdown, known)).toBe(markdown);
  });
});
