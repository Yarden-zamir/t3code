import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { type M, msg, mSource } from "gt-i18n";

/** A reset time as a short text: the hour, and the date when it is not on the day of `now`. */
export function resetTimeText(iso: string, now: number, locale?: string): string {
  const reset = DateTime.toDate(DateTime.makeUnsafe(iso));
  const sameDay = reset.toDateString() === DateTime.toDate(DateTime.makeUnsafe(now)).toDateString();
  return reset.toLocaleString(locale, {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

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
  const time = resetTimeText(notice.fullUntil, DateTime.toEpochMillis(item.updatedAt), locale);
  return resolve(msg`${{ from }} is full until ${{ time }}. Continued on ${{ to }}.`);
}
