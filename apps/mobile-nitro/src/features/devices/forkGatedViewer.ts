import { requestHeadersRecord } from "@t3tools/client-runtime/fork/requestHeaderRules";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";

const MAX_VIEWER_REFUSALS = 3;
const GATED_VIEWER_DEADLINE_MS = 20_000;

/**
 * Fork: what a viewer says that cannot connect to `address`, or null without a gate. The sockets of
 * a web page send no request headers, so a machine behind an access gate refuses them.
 */
export const gatedViewerMessage = (address: string, m: MessageResolver): string | null =>
  requestHeadersRecord(address) === undefined
    ? null
    : m(
        msg(
          "This viewer does not work through the access gate of the machine. Open it on the machine or in the desktop app.",
        ),
      );

/** Counts refusals since the viewer last connected. */
export function createRefusalLimit() {
  let refusals = 0;
  return {
    /** Whether another try is allowed after this refusal. */
    refused: () => ++refusals < MAX_VIEWER_REFUSALS,
    reset: () => {
      refusals = 0;
    },
  };
}

/** Fork: ends the device viewer after a few refusals, instead of asking for new access forever. */
export function useViewerRefusals(address: string | undefined, refresh: () => void) {
  const m = useMessages();
  const [limit] = useState(createRefusalLimit);
  const [message, setMessage] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const gated = address === undefined ? null : gatedViewerMessage(address, m);
  // The page can also retry by itself without a refusal, so a gated viewer gets a deadline.
  useEffect(() => {
    if (gated === null || connected || message !== null) return;
    const timer = setTimeout(() => setMessage(gated), GATED_VIEWER_DEADLINE_MS);
    return () => clearTimeout(timer);
  }, [gated, connected, message]);
  return {
    message,
    onUnauthorized: () => {
      if (limit.refused()) return refresh();
      setMessage(gated ?? m(msg("Device viewer could not load. Reconnect to try again.")));
    },
    onInputConnected: (value: boolean) => {
      if (value) limit.reset();
      setConnected(value);
    },
    retry: () => {
      limit.reset();
      setMessage(null);
      refresh();
    },
  };
}
