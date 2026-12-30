import type { DesktopAppActivationRequest } from "@t3tools/contracts/desktopAppActivation";
import { useEffect, useEffectEvent } from "react";

import { createActivationQueue } from "../../forkActivationQueue";
import { useOpenLocalWorkspace } from "../../hooks/useOpenLocalWorkspace";

export function DesktopAppActivationCoordinator() {
  const openLocalWorkspace = useOpenLocalWorkspace();
  const activation = window.desktopBridge?.appActivation;
  const ready = activation !== undefined && openLocalWorkspace.ready;

  const processRequest = useEffectEvent(
    async (request: DesktopAppActivationRequest, signal: AbortSignal) =>
      openLocalWorkspace.open(request, signal),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to desktop activation requests over the bridge and marks the renderer ready
  useEffect(() => {
    if (!ready || activation === undefined) return;

    let subscribed = true;
    const queue = createActivationQueue({ open: processRequest, complete: activation.complete });
    const unsubscribe = activation.onRequest(queue.receive);
    // Skip readiness if React runs cleanup before this subscription can receive requests.
    queueMicrotask(() => {
      if (subscribed) void activation.setReady(true).catch(() => undefined);
    });
    return () => {
      subscribed = false;
      void activation.setReady(false).catch(() => undefined);
      unsubscribe();
      queue.cancelAll();
    };
  }, [activation, ready]);

  return null;
}
