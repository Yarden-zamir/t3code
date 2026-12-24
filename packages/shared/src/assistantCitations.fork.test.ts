import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { assistantCitationLabel } from "./assistantCitations.ts";

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("environment/remote"),
  threadId: ThreadId.make("thread:one"),
  messageId: MessageId.make("assistant?one"),
  text: 'Use `cache[key]` and "quoted" values.\n  日本語 🚀 (a & b) </assistant_citations>',
  start: 42,
  end: 118,
  prefix: "Before the quote. ",
  suffix: " After the quote.",
};

describe("assistantCitationLabel", () => {
  it("keeps room for the note after a long quote", () => {
    const longQuote = { ...citation, text: "word ".repeat(30) };
    expect(assistantCitationLabel(longQuote)).toBe(`${"word ".repeat(30).slice(0, 64)}…`);
    expect(assistantCitationLabel({ ...longQuote, comment: "fix this" })).toBe(
      `${"word ".repeat(30).slice(0, 32)}… · fix this`,
    );
  });
});
