import { DEFAULT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { useState } from "react";

import type { DetailRoutes } from "../../routes.ts";
import { useIsTerminalThread } from "../terminal/forkTerminalThread.tsx";
import { ForkTerminalScreen } from "../terminal/ForkTerminalScreen.tsx";
import { ThreadTerminalScreen } from "../terminal/ThreadTerminalScreen.tsx";
import { useForkThreadVisits } from "./forkThreadVisits.ts";
import { type ThreadInspectorPreviewProps, ThreadScreen } from "./ThreadScreen.tsx";

/**
 * Fork: the Thread route. A terminal thread shows its terminal here, so links, the thread list and
 * Back treat it like every other thread. Everything else is the chat.
 */
export function ForkThreadScreen(props?: {
  readonly inspectorPreview?: ThreadInspectorPreviewProps;
}) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const route = useRoute().params as DetailRoutes["Thread"];
  const preview = props?.inspectorPreview;
  const { environmentId, threadId } = preview ?? route;
  const threadRef = { environmentId, threadId };
  const terminal = useIsTerminalThread(threadRef);
  // A terminal thread records its own visits, see useForkTerminalThreadView.
  useForkThreadVisits(terminal ? null : threadRef);
  const [terminalId, setTerminalId] = useState<string>();
  if (!terminal) return <ThreadScreen {...(preview ? { inspectorPreview: preview } : {})} />;
  if (preview === undefined) return <ForkTerminalScreen />;
  return (
    <ThreadTerminalScreen
      inspector={{
        environmentId,
        threadId,
        terminalId,
        onSelectTerminalId: setTerminalId,
        onMaximize: (shown) => {
          if (shown === DEFAULT_TERMINAL_ID) preview.onMaximize();
          else navigation.push("ThreadTerminal", { environmentId, threadId, terminalId: shown });
        },
        onClose: preview.onBackToAgents ?? (() => {}),
      }}
    />
  );
}
