import type {
  DesktopAppActivationMessage,
  DesktopAppActivationRequest,
  DesktopAppActivationResponse,
} from "@t3tools/contracts/desktopAppActivation";

/**
 * Fork: opens the requests of `t3 app` one after another. The desktop app cancels a request when
 * its command stopped waiting. That frees the queue at once, and `open` must do nothing more.
 */
export function createActivationQueue(input: {
  readonly open: (
    request: DesktopAppActivationRequest,
    signal: AbortSignal,
  ) => Promise<DesktopAppActivationResponse>;
  readonly complete: (response: DesktopAppActivationResponse) => Promise<void>;
}) {
  const waiting = new Map<string, () => void>();
  let queue = Promise.resolve();
  return {
    receive: (message: DesktopAppActivationMessage): void => {
      if (message.type === "cancel") return waiting.get(message.requestId)?.();
      // From a newer desktop app.
      if (message.type !== "open-workspace") return;
      const controller = new AbortController();
      const { promise: cancelled, resolve } = Promise.withResolvers<void>();
      waiting.set(message.requestId, () => {
        controller.abort();
        resolve();
      });
      const run = async () => {
        if (controller.signal.aborted) return;
        const response = await input.open(message, controller.signal);
        if (!controller.signal.aborted) await input.complete(response);
      };
      queue = queue
        .then(() => Promise.race([run(), cancelled]))
        .catch(() => undefined)
        .finally(() => waiting.delete(message.requestId));
    },
    /** The window takes no requests now, and the desktop app told every command so. */
    cancelAll: (): void => {
      for (const cancel of waiting.values()) cancel();
    },
  };
}
