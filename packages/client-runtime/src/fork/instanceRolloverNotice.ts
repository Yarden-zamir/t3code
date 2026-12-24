import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { type M, msg, mSource } from "gt-i18n";

/**
 * Fork: the line of a notification. A switch to another provider instance is written here, in the
 * language and time zone of the viewer; every other notification keeps the text of the server.
 */
export function notificationSummary(
  item: Pick<
    Extract<OrchestrationV2TurnItem, { type: "notification" }>,
    "source" | "summary" | "updatedAt"
  >,
  resolve: M = mSource,
  locale?: string,
): string {
  const notice = item.source.kind === "system" ? item.source.instanceRollover : undefined;
  if (notice === undefined) return item.summary;
  const { from, to } = notice;
  if (notice.fullUntil === undefined) {
    return resolve(msg`${{ from }} is full. Continued on ${{ to }}.`);
  }
  const reset = DateTime.toDate(DateTime.makeUnsafe(notice.fullUntil));
  const sameDay = reset.toDateString() === DateTime.toDate(item.updatedAt).toDateString();
  const time = reset.toLocaleString(locale, {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
  return resolve(msg`${{ from }} is full until ${{ time }}. Continued on ${{ to }}.`);
}
