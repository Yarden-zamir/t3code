import type {
  BrowserExtensionThreadCard,
  BrowserExtensionThreadStatus,
} from "@t3tools/contracts/forkExtension";
import type { ThreadCardStatus, ThreadStatusTone } from "@t3web/components/sidebar/threadCardParts";

export function threadCardStatusForExtension(
  card: BrowserExtensionThreadCard,
): ThreadCardStatus | null {
  switch (card.status) {
    case "approval":
      return { label: "Approval", icon: "approval", className: "text-warning", tone: "warning" };
    case "input":
      return {
        label: "Input",
        icon: "input",
        className: "text-indigo-600 dark:text-indigo-300",
        tone: "input",
      };
    case "request":
      return { label: "Request", icon: "request", className: "text-guest", tone: "guest" };
    case "preparing":
      return { label: "Setting up", icon: "working", className: "text-info", tone: "info" };
    case "working":
      return {
        label: card.goal?.status === "active" ? "Goal" : "Working",
        icon: "working",
        className: "text-info",
        tone: "info",
      };
    case "waiting":
      return {
        label: "Waiting",
        icon: "waiting",
        className: "text-muted-foreground",
        tone: "neutral",
      };
    case "limited":
      return { label: "Limited", icon: "failed", className: "text-warning", tone: "warning" };
    case "failed":
      return { label: "Failed", icon: "failed", className: "text-error", tone: "error" };
    case "ready":
      if (card.woke) {
        return { label: "Woke", icon: "woke", className: "text-warning", tone: "warning" };
      }
      if (card.unread) {
        return { label: "Done", icon: "done", className: "text-success", tone: "success" };
      }
      return null;
  }
}

export interface ListBadgeSummary {
  readonly label: string;
  readonly tone: ThreadStatusTone;
  readonly icon: NonNullable<ThreadCardStatus["icon"]> | "idle" | "watching";
  readonly count: number;
  readonly activePulse: boolean;
}

const STATUS_PRIORITY: Readonly<Record<BrowserExtensionThreadStatus, number>> = {
  approval: 100,
  input: 95,
  request: 90,
  working: 80,
  preparing: 78,
  failed: 70,
  limited: 68,
  waiting: 60,
  ready: 10,
};

export function summarizeListBadge(
  threads: ReadonlyArray<BrowserExtensionThreadCard>,
): ListBadgeSummary | null {
  if (threads.length === 0) return null;

  let top = threads[0]!;
  let topRank = -1;

  for (const thread of threads) {
    let rank = STATUS_PRIORITY[thread.status];
    if (thread.status === "ready") {
      if (thread.woke) rank = 50;
      else if (thread.unread) rank = 45;
      else if (thread.linkedWatchTarget?.watching) rank = 30;
    }
    if (rank > topRank) {
      topRank = rank;
      top = thread;
    }
  }

  const cardStatus = threadCardStatusForExtension(top);
  if (cardStatus !== null && cardStatus.icon !== null) {
    return {
      label: cardStatus.label,
      tone: cardStatus.tone,
      icon: cardStatus.icon,
      count: threads.length,
      activePulse: top.status === "working" || top.status === "preparing",
    };
  }

  const anyWatching = threads.some((thread) => thread.linkedWatchTarget?.watching);
  if (anyWatching) {
    return {
      label: "Watching",
      tone: "info",
      icon: "watching",
      count: threads.length,
      activePulse: false,
    };
  }

  return {
    label: threads.length === 1 ? "T3" : `${threads.length} T3`,
    tone: "neutral",
    icon: "idle",
    count: threads.length,
    activePulse: false,
  };
}

export function formatCompactElapsed(isoDate: string | null, nowMs: number): string | null {
  if (!isoDate) return null;
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) return null;
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (elapsedSeconds < 60) return `${elapsedSeconds}s`;
  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function formatCompactRelativeAge(isoDate: string, nowMs: number): string {
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) return "";
  const diffSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSeconds < 60) return "now";
  const minutes = Math.floor(diffSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.floor(months / 12)}y`;
}
