import { useAtomValue } from "@effect/atom-react";
import { EMPTY_TERMINAL_SESSION_STATE } from "@t3tools/client-runtime/state/terminal";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isTerminalThread } from "@t3tools/contracts/forkTerminalThreads";
import { DEFAULT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { msg } from "gt-i18n";
import { useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useKnownTerminalSessions } from "../../state/terminal.ts";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads.ts";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useTheme } from "../../ui/theme.ts";
import { NavigateOnly } from "./forkNavigateOnly.ts";
import { useForkTerminalThreadView } from "./forkTerminalThread.tsx";
import { ThreadTerminalScreen } from "./ThreadTerminalScreen.tsx";

/**
 * Fork: the terminal routes. A link from another app may only navigate, but showing a terminal
 * thread starts its saved shell or program when the server has none. So the main terminal of such a
 * link attaches to a running shell only, and without one the user starts it here.
 */
export function ForkTerminalScreen() {
  const route = useRoute().params as DetailRoutes["ThreadTerminal"];
  const { environmentId, threadId, terminalId, fromOutside } = route;
  const threadRef = { environmentId, threadId };
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const outline = useAtomValue(environmentThreadDetails.threadOutlineAtom(threadRef));
  const thread = shell ?? outline?.projection.thread ?? null;
  const { sessions } = useKnownTerminalSessions(threadRef);
  const isMain = !terminalId?.trim() || terminalId === DEFAULT_TERMINAL_ID;
  // A thread that is not known yet can be a terminal thread.
  const navigateOnly =
    fromOutside === true && isMain && (thread === null || isTerminalThread(thread));
  const gone = sessions?.every(({ target }) => target.terminalId !== DEFAULT_TERMINAL_ID) === true;
  if (navigateOnly && gone && shell !== null) return <EndedTerminal threadRef={threadRef} />;
  return (
    <NavigateOnly value={navigateOnly}>
      <ThreadTerminalScreen key={String(navigateOnly)} />
    </NavigateOnly>
  );
}

const ENDED = { ...EMPTY_TERMINAL_SESSION_STATE, status: "exited", version: 1 } as const;

/** A terminal thread whose shell the server no longer has, with the button that starts one. */
function EndedTerminal(props: { readonly threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  const m = useMessages();
  const view = useForkTerminalThreadView(props.threadRef, DEFAULT_TERMINAL_ID, ENDED);
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg({ context: "screen title" })`Terminal`), ...view?.header }}
      />
      <View layout={{ flex: 1 }} />
      {view?.footer}
    </View>
  );
}
