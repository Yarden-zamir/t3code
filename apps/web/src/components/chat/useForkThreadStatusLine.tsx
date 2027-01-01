import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  forkEffectiveSnoozed,
  forkThreadWokeAt,
} from "@t3tools/client-runtime/state/fork-terminal-threads";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AlarmClockIcon } from "lucide-react";
import { useState } from "react";

import { useNowAfter } from "../../hooks/useDeadline";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useMarkThreadVisited } from "../../hooks/useThreadActions";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatRelativeTimeUntilLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { isThreadWokeUnseen } from "../ChatView.logic";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettledThreadStatusLine, ThreadStatusLine } from "./ThreadStatusLine";

/**
 * Fork: the line that shows the snoozed, settled or woke state of a terminal thread, and lets the
 * user wake, un-settle or dismiss. A bell or an ended program of its main terminal wakes it.
 * Limit: a copy of the status line part of `useThreadLifecycle`, which needs a composer.
 * Revisit when upstream splits that part out of `useThreadLifecycle`.
 */
export function useForkThreadStatusLine(input: {
  readonly threadRef: ScopedThreadRef;
  readonly thread: EnvironmentThreadShell;
  readonly supportsSnooze: boolean;
  readonly supportsSettlement: boolean;
  readonly canOperate: boolean;
}) {
  const { threadRef, thread } = input;
  const threadKey = scopedThreadKey(threadRef);
  const now = new Date(useNowAfter(Date.parse(thread.snoozedUntil ?? "") || null)).toISOString();
  const nowMinute = useNowMinute();
  const wokeAt = input.supportsSnooze ? forkThreadWokeAt(thread, { now }) : null;
  const markThreadVisited = useMarkThreadVisited();
  const localVisitedAt = useUiStateStore((store) => store.threadLastVisitedAtById[threadKey]);
  const commands = {
    unsettle: useOrchestrationCommand(threadEnvironment.unsettle, { reportFailure: false }),
    unsnooze: useOrchestrationCommand(threadEnvironment.unsnooze, { reportFailure: false }),
  };
  const [busyThreadKey, setBusyThreadKey] = useState<string | null>(null);
  const isBusy = busyThreadKey === threadKey;
  const run = async (command: keyof typeof commands, failureTitle: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setBusyThreadKey(threadKey);
    // Commands settle into a result, so this always runs.
    const result = await commands[command]({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, reason: "user" },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    }
    setBusyThreadKey((current) => (current === threadKey ? null : current));
  };

  const settled = thread.settledOverride === "settled";
  if (input.supportsSnooze && forkEffectiveSnoozed(thread, { now })) {
    return (
      <ThreadStatusLine
        icon={<AlarmClockIcon />}
        label={
          thread.snoozedUntil
            ? `Snoozed, ${formatRelativeTimeUntilLabel(thread.snoozedUntil)}`
            : "Snoozed"
        }
        // The relative time reads the clock; this re-renders it on the minute.
        clockMinute={nowMinute}
        actionLabel={isBusy ? "Waking..." : "Wake now"}
        actionDisabled={!input.canOperate || isBusy}
        onAction={() => void run("unsnooze", "Failed to wake thread")}
      />
    );
  }
  if (input.supportsSettlement && settled) {
    return (
      <SettledThreadStatusLine
        settledAt={thread.settledAt ?? null}
        isUnsettling={isBusy}
        actionDisabled={!input.canOperate || isBusy}
        onAction={() => void run("unsettle", "Failed to un-settle thread")}
      />
    );
  }
  const wokeUnseen = isThreadWokeUnseen({
    wokeAt,
    settled,
    lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisitedAt),
    latestRunCompletedAt: thread.latestRun?.completedAt ?? null,
  });
  if (!wokeUnseen || wokeAt === null) return null;
  return (
    <ThreadStatusLine
      icon={<AlarmClockIcon />}
      label="Woke from snooze"
      actionLabel="Dismiss"
      onAction={() => markThreadVisited(threadRef, wokeAt)}
    />
  );
}
