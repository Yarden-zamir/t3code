import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { isThreadMoveMessage } from "@t3tools/contracts/orchestratorMcp";

import { resolveUserMessagePresentation } from "../userMessage.ts";

/**
 * Fork: where "Scroll to message" can go. `reply` is the last message from the agent, `unread` the
 * first one that came since the last visit, `own` the last message that the owner wrote.
 */
export type ScrollTargetKind = "reply" | "unread" | "own";

/** The pill goes to the first of these that starts above the view. */
const SCROLL_TARGET_ORDER = [
  "reply",
  "unread",
  "own",
] as const satisfies ReadonlyArray<ScrollTargetKind>;

type SourceMessage = Parameters<typeof resolveUserMessagePresentation>[0] & {
  readonly id: string;
  readonly runId?: string | null;
  readonly streaming?: boolean;
  readonly linkedSender?: unknown;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
};

/** How far the thread was read when this visit began. All times are ISO strings of the server. */
export interface ScrollTargetVisit {
  /** `lastVisitedAt` of the thread, before this visit moved it. */
  readonly readUntil: string;
  /** Messages that came later were watched as they came, so they are not unread. */
  readonly openedAt: string;
  /** When the latest finished turn ended, as the unread mark of the sidebar reads it. */
  readonly resultAt: string | null;
  /** The run of that turn, or null when it is not known. */
  readonly resultRunId: string | null;
}

export type ScrollTargets = Readonly<Record<ScrollTargetKind, string | null>>;

/** Who wrote the message, or null for a message that is no target: automation, another agent, a guest. */
function scrollTargetAuthor(message: SourceMessage): "agent" | "owner" | null {
  if (message.role === "assistant") {
    // The rows of a timeline can lack the text of a reply that streams.
    return message.streaming === true || message.text.trim() !== "" ? "agent" : null;
  }
  if (message.role !== "user" || isThreadMoveMessage(message)) return null;
  return resolveUserMessagePresentation(message).attribution === null ? "owner" : null;
}

/** The message ids that the timeline can go to. `messages` are the shown ones, oldest first. */
export function scrollTargets(input: {
  readonly messages: ReadonlyArray<SourceMessage>;
  readonly visit: ScrollTargetVisit | null;
  /** False while the server holds older messages that this client did not load. */
  readonly historyComplete: boolean;
}): ScrollTargets {
  const { messages } = input;
  return {
    reply: messages.findLast((message) => scrollTargetAuthor(message) === "agent")?.id ?? null,
    own: messages.findLast((message) => scrollTargetAuthor(message) === "owner")?.id ?? null,
    unread: firstUnread(input),
  };
}

function firstUnread({
  messages,
  visit,
  historyComplete,
}: Parameters<typeof scrollTargets>[0]): string | null {
  if (visit === null) return null;
  const readUntil = Date.parse(visit.readUntil);
  const openedAt = Date.parse(visit.openedAt);
  if (Number.isNaN(readUntil) || Number.isNaN(openedAt)) return null;
  // Without a read message in the loaded part, the first unread one can be in the older part.
  if (!historyComplete && !messages.some((message) => Date.parse(message.createdAt) <= readUntil))
    return null;
  const replies = messages.filter(
    (message) =>
      Date.parse(message.createdAt) <= openedAt && scrollTargetAuthor(message) === "agent",
  );
  const first = replies.find((message) => Date.parse(message.updatedAt) > readUntil);
  if (first) return first.id;
  // "Mark unread" puts the visit exactly 1 ms before the end of the turn, which is after its last
  // message. Only a reply of that turn is meant: a failed turn can have none.
  const last = replies.at(-1);
  return visit.resultAt !== null &&
    Date.parse(visit.resultAt) === readUntil + 1 &&
    visit.resultRunId !== null &&
    last?.runId === visit.resultRunId
    ? last.id
    : null;
}

/** The targets that start above the view, the one that the pill goes to first. */
export function scrollTargetsAbove(
  targets: ScrollTargets,
  startsAbove: (messageId: string) => boolean,
): ReadonlyArray<{ readonly kind: ScrollTargetKind; readonly messageId: string }> {
  return SCROLL_TARGET_ORDER.flatMap((kind) => {
    const messageId = targets[kind];
    return messageId !== null && startsAbove(messageId) ? [{ kind, messageId }] : [];
  });
}
