import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useClosedViewStore } from "../../closedViewStore";
import {
  rightPanelHostRef,
  type RightPanelSurface,
  type ThreadSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import { readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { toastManager } from "../ui/toast";

/** This chat when it is a side chat, else the side chat tab its right panel shows. */
export function sideChatInView(
  thread: { readonly lineage: { readonly sideChat?: boolean | undefined } } | undefined,
  threadRef: ScopedThreadRef | null,
  surface: RightPanelSurface | null,
): ScopedThreadRef | null {
  if (thread?.lineage.sideChat === true) return threadRef;
  if (surface?.kind !== "thread" || threadRef === null) return null;
  const ref = scopeThreadRef(threadRef.environmentId, surface.threadId);
  return readThreadShell(ref)?.lineage.sideChat === true ? ref : null;
}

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
    // Read before the tab closes: a nested side chat's tab sits in the panel that shows it, which
    // can belong to a thread above its parent.
    const hostRef = rightPanelHostRef(threadRef);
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
    const surface: ThreadSurface = {
      id: `thread:${threadRef.threadId}`,
      kind: "thread",
      threadId: threadRef.threadId,
    };
    const panelRefs = new Map<string, ScopedThreadRef>();
    if (hostRef !== threadRef) panelRefs.set(scopedThreadKey(hostRef), hostRef);
    if (parentThreadId !== null) {
      const parentRef = scopeThreadRef(threadRef.environmentId, parentThreadId);
      panelRefs.set(scopedThreadKey(parentRef), parentRef);
    }
    for (const panelRef of panelRefs.values()) {
      useRightPanelStore.getState().closeSurface(panelRef, surface.id);
      useClosedViewStore.getState().forget({ kind: "panel-tab", threadRef: panelRef, surface });
    }
    await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  };
}
