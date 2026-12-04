import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useClosedViewStore } from "../../closedViewStore";
import { useRightPanelStore, type ThreadSurface } from "../../rightPanelStore";
import { readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { toastManager } from "../ui/toast";

/**
 * Turns a side chat into a full thread, closes its tab in the parent's panel, and opens it.
 * Promotion is one-way; the way out is the normal archive or delete.
 */
export function usePromoteSideChat() {
  const gt = useGT();
  const navigate = useNavigate();
  const promote = useAtomCommand(threadEnvironment.promoteSideChat, { reportFailure: false });
  return async (threadRef: ScopedThreadRef): Promise<void> => {
    const parentThreadId = readThreadShell(threadRef)?.lineage.parentThreadId ?? null;
    const result = await promote({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    if (result._tag !== "Success") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not open the side chat as a thread`,
        ...(error instanceof Error ? { description: error.message } : {}),
      });
      return;
    }
    if (parentThreadId !== null) {
      const parentRef = scopeThreadRef(threadRef.environmentId, parentThreadId);
      const surface: ThreadSurface = {
        id: `thread:${threadRef.threadId}`,
        kind: "thread",
        threadId: threadRef.threadId,
      };
      useRightPanelStore.getState().closeSurface(parentRef, surface.id);
      useClosedViewStore.getState().forget({ kind: "panel-tab", threadRef: parentRef, surface });
    }
    await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  };
}
