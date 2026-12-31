import { linkedMessageLoadId } from "@t3tools/shared/threadMessageLinks";

/**
 * Fork: the ids that a part of a thread link can name, the likely one first. A thread or message id
 * can hold percent escapes of its own (`thread:delegated-task:command%3A…`), and a link holds an id
 * either as written or percent-encoded. An encoded one has no `:` left, which tells the two apart,
 * so a client rarely asks for the wrong one first.
 */
export function linkedIds(part: string): readonly [string, string | null] {
  const decoded = linkedMessageLoadId(part);
  if (decoded === part) return [part, null];
  return part.includes(":") ? [part, decoded] : [decoded, part];
}
