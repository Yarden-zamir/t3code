import { useRoute } from "nitro-ui-navigation";
import { useState } from "react";

import type { DetailRoutes } from "../../routes.ts";
import { useIsTerminalThread } from "../terminal/forkTerminalThread.tsx";
import { ThreadTerminalScreen } from "../terminal/ThreadTerminalScreen.tsx";
import { type ThreadInspectorPreviewProps, ThreadScreen } from "./ThreadScreen.tsx";

/**
 * Fork: the Thread route. A terminal thread shows its terminal here, so links, the thread list and
 * Back treat it like every other thread. Everything else is the chat.
 */
export function ForkThreadScreen(props?: {
  readonly inspectorPreview?: ThreadInspectorPreviewProps;
}) {
  const route = useRoute().params as DetailRoutes["Thread"];
  const preview = props?.inspectorPreview;
  const { environmentId, threadId } = preview ?? route;
  const terminal = useIsTerminalThread({ environmentId, threadId });
  const [terminalId, setTerminalId] = useState<string>();
  if (!terminal) return <ThreadScreen {...(preview ? { inspectorPreview: preview } : {})} />;
  if (preview === undefined) return <ThreadTerminalScreen />;
  return (
    <ThreadTerminalScreen
      inspector={{
        environmentId,
        threadId,
        terminalId,
        onSelectTerminalId: setTerminalId,
        onMaximize: preview.onMaximize,
        onClose: preview.onBackToAgents ?? (() => {}),
      }}
    />
  );
}
