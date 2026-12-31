import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

/** Fork: the pages that only the fork has. Each tab stack holds them. */
export type ForkDetailRoutes = {
  /** The name and the icon of a sidebar tab. */
  ForkSidebarTab: { readonly tabId: string };
  /** The pinned messages of one thread, or of every machine. */
  ForkPinnedMessages:
    | { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
    | undefined;
};
