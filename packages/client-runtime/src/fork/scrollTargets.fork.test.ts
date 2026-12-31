import { describe, expect, it } from "vite-plus/test";

import { scrollTargets, scrollTargetsAbove, type ScrollTargetVisit } from "./scrollTargets.ts";

type Message = Parameters<typeof scrollTargets>[0]["messages"][number];

const at = (minute: number, second = 0) =>
  `2026-12-31T10:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;

const message = (
  id: string,
  role: "user" | "assistant",
  minute: number,
  extra: Partial<Message> = {},
): Message => ({ id, role, text: id, createdAt: at(minute), updatedAt: at(minute, 30), ...extra });

const visit = (readUntil: number, openedAt: number): ScrollTargetVisit => ({
  readUntil: at(readUntil),
  openedAt: at(openedAt),
  resultAt: null,
  resultRunId: null,
});
/** "Mark unread" of a turn that ended at minute 9. */
const marked = (resultRunId: string | null): ScrollTargetVisit => ({
  ...visit(0, 20),
  readUntil: "2026-12-31T10:08:59.999Z",
  resultAt: at(9),
  resultRunId,
});

const talk = [
  message("ask-1", "user", 1),
  message("reply-1", "assistant", 2),
  message("ask-2", "user", 5),
  message("reply-2a", "assistant", 6),
  message("reply-2b", "assistant", 8),
];

const withRuns = talk.map((entry) => ({
  ...entry,
  runId: `run-${entry.id.at(/\d/.exec(entry.id)!.index)}`,
}));

describe("scrollTargets", () => {
  it.each<{
    name: string;
    messages: ReadonlyArray<Message>;
    expected: { reply: string | null; own: string | null };
  }>([
    {
      name: "the last of each author",
      messages: talk,
      expected: { reply: "reply-2b", own: "ask-2" },
    },
    { name: "an empty chat", messages: [], expected: { reply: null, own: null } },
    {
      name: "an empty reply is no message, a streaming one is",
      messages: [
        ...talk,
        message("empty", "assistant", 9, { text: " \n" }),
        message("streams", "assistant", 10, { text: "", streaming: true }),
        message("empty-too", "assistant", 11, { text: "" }),
      ],
      expected: { reply: "streams", own: "ask-2" },
    },
    {
      name: "only the owner's own words count as from you",
      messages: [
        ...talk,
        message("from-agent", "user", 9, { createdBy: "agent", creationSource: "mcp" }),
        message("from-app", "user", 9, { createdBy: "agent", creationSource: "server" }),
        message("scheduled", "user", 10, {
          scheduledTaskId: "task" as NonNullable<Message["scheduledTaskId"]>,
        }),
        message("guest", "user", 11, {
          context: {
            guest: { text: "hi", name: "Ann" } as NonNullable<Message["context"]>["guest"],
          },
        }),
        message("thread:import:0a:continue", "user", 12, { linkedSender: {} }),
      ],
      expected: { reply: "reply-2b", own: "ask-2" },
    },
  ])("$name", ({ messages, expected }) => {
    expect(scrollTargets({ messages, visit: null, historyComplete: true })).toEqual({
      ...expected,
      unread: null,
    });
  });

  it.each<{
    name: string;
    visit: ScrollTargetVisit | null;
    messages?: ReadonlyArray<Message>;
    historyComplete?: boolean;
    expected: string | null;
  }>([
    { name: "no visit mark", visit: null, expected: null },
    { name: "an unreadable mark", visit: { ...visit(3, 20), readUntil: "?" }, expected: null },
    { name: "nothing newer", visit: visit(9, 20), expected: null },
    {
      name: "the first of several, not the owner's own",
      visit: visit(3, 20),
      expected: "reply-2a",
    },
    {
      name: "a reply that went on after the visit",
      visit: { ...visit(6, 20), readUntil: at(6, 10) },
      expected: "reply-2a",
    },
    { name: "a reply that came while the thread was open", visit: visit(3, 4), expected: null },
    {
      name: "older history without a read message",
      visit: visit(0, 20),
      historyComplete: false,
      expected: null,
    },
    {
      name: "older history with a read message",
      visit: visit(3, 20),
      historyComplete: false,
      expected: "reply-2a",
    },
    { name: "a thread that was never read, all loaded", visit: visit(0, 20), expected: "reply-1" },
    {
      name: "Mark unread, 1 ms before the end of the turn",
      visit: marked("run-2"),
      messages: withRuns,
      expected: "reply-2b",
    },
    {
      name: "Mark unread of a failed turn without text",
      visit: marked("run-3"),
      messages: [...withRuns, message("ask-3", "user", 8, { runId: "run-3" })],
      expected: null,
    },
    {
      name: "a failed turn without text after the visit",
      visit: { ...visit(9, 20), resultAt: at(12), resultRunId: "run-3" },
      messages: withRuns,
      expected: null,
    },
  ])("unread: $name", ({ visit, messages = talk, historyComplete = true, expected }) => {
    expect(scrollTargets({ messages, visit, historyComplete }).unread).toBe(expected);
  });
});

describe("scrollTargetsAbove", () => {
  const targets = { reply: "r", unread: "u", own: "o" };
  it.each([
    { above: "ruo", kinds: ["reply", "unread", "own"] },
    { above: "uo", kinds: ["unread", "own"] },
    { above: "o", kinds: ["own"] },
    { above: "", kinds: [] },
  ])("above: '$above'", ({ above, kinds }) => {
    const found = scrollTargetsAbove(targets, (id) => above.includes(id));
    expect(found.map((target) => target.kind)).toEqual(kinds);
  });

  it("leaves out a target that does not exist", () => {
    expect(scrollTargetsAbove({ reply: null, unread: null, own: "o" }, () => true)).toEqual([
      { kind: "own", messageId: "o" },
    ]);
  });
});
