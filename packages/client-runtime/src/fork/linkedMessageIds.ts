import { MessageId } from "@t3tools/contracts/baseSchemas";
import { linkedMessageLoadId } from "@t3tools/shared/threadMessageLinks";

/**
 * Fork: the message ids that the fragment of a thread link can name, the likely one first. An id
 * can hold percent escapes of its own (`message:mcp:client%3A…`), and a link holds an id either as
 * written or percent-encoded. An encoded one has no `:` left, which tells the two apart, so a wrong
 * guess rarely loads the history for nothing.
 */
export function linkedMessageIds(fragment: string): readonly [MessageId, MessageId | null] {
  const written = MessageId.make(fragment);
  const decoded = MessageId.make(linkedMessageLoadId(fragment));
  if (decoded === written) return [written, null];
  return fragment.includes(":") ? [written, decoded] : [decoded, written];
}
