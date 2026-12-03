// Fork: a resume after a user stop sends the messages steered into the stopped turn as its prompt.
// The `--resume-session-at` pin sits before those steers and branches the transcript, so without
// this prompt the agent forgets them.
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as Predicate from "effect/Predicate";

interface ClaudeSteerableMessage {
  readonly isQueuedCommand?: unknown;
  readonly message: { readonly content: unknown };
}

const messageText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .flatMap((block: unknown) =>
            Predicate.isObject(block) && block.type === "text" && typeof block.text === "string"
              ? [block.text]
              : [],
          )
          .join("\n")
      : "";

/** The prompt that resumes a turn with steered messages, or none without steers.
 * `end` is the index after the last message before the trailing aborts. */
export function claudeResumePrompt(
  messages: ReadonlyArray<ClaudeSteerableMessage>,
  end: number,
): string | undefined {
  if (end === messages.length) return undefined;
  const pin = messages.slice(0, end).findLastIndex((message) => message.isQueuedCommand !== true);
  // Image-only steers have no text, so they are dropped.
  const steers = messages
    .slice(pin + 1, end)
    .map((message) => messageText(message.message.content))
    .filter((text) => text.trim() !== "");
  if (steers.length === 0) return undefined;
  return [...steers, "Continue from where you left off."].join("\n\n");
}

/** The resume message with the steers as its text. Without a resume prompt it stays unchanged. */
export const withClaudeResumePrompt = (
  message: SDKUserMessage | null,
  resumePrompt: string | undefined,
): SDKUserMessage | null =>
  message === null || resumePrompt === undefined
    ? message
    : {
        ...message,
        message: { ...message.message, content: [{ type: "text", text: resumePrompt }] },
      };
