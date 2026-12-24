import { forkSummaryOmittedItems } from "../sideThread.ts";

/** Fork: what a side chat's origin row says about how much of the parent its summary left out. */
export function forkSideChatSummary(
  projection: Parameters<typeof forkSummaryOmittedItems>[0] | null,
): { readonly summaryOmittedItems?: number } {
  const summaryOmittedItems = projection === null ? null : forkSummaryOmittedItems(projection);
  return summaryOmittedItems === null ? {} : { summaryOmittedItems };
}
