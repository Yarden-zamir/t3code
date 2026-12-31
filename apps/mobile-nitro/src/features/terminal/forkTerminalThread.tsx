import { useAtomValue } from "@effect/atom-react";
import { terminalShellOptions } from "@t3tools/client-runtime/state/fork-terminal-thread-creation";
import { terminalThreadState } from "@t3tools/client-runtime/state/fork-terminal-threads";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { TerminalSessionState } from "@t3tools/client-runtime/state/terminal";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isTerminalThread,
  TERMINAL_THREAD_INSTANCE_ID,
  terminalThreadCommandTitle,
  terminalThreadShell,
} from "@t3tools/contracts/forkTerminalThreads";
import { DEFAULT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { terminalThreadLaunch } from "@t3tools/shared/terminalThreadLaunch";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { type ReactNode, useEffect, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import { copyText } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  readEnvironmentScope,
  serverEnvironment,
  useEnvironmentScope,
} from "../../state/server.ts";
import { terminalEnvironment } from "../../state/terminal.ts";
import {
  environmentThreadShells,
  projectAtomOrNone,
  threadEnvironment,
  visitThread,
} from "../../state/threads.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { Button } from "../../ui/Button.tsx";
import type { MenuItem } from "../../ui/NavigationBar.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption, dismissKeyboard } from "../../ui/uikit.ts";
import { useThreadTitleMenu } from "../thread/useThreadTitleMenu.ts";

const selectIsTerminalThread = (thread: EnvironmentThreadShell | null) =>
  thread !== null && isTerminalThread(thread);

/** Fork: whether the thread is a terminal thread. False until the thread list has the thread. */
export function useIsTerminalThread(threadRef: ScopedThreadRef): boolean {
  return useAtomValue(
    environmentThreadShells.quietThreadShellAtom(threadRef),
    selectIsTerminalThread,
  );
}

/** The terminal a screen asks for: its own choice, else the main one of a terminal thread. */
export function useTerminalId(
  threadRef: ScopedThreadRef,
  asked: string | undefined,
): string | null {
  const terminalThread = useIsTerminalThread(threadRef);
  return asked?.trim() ? asked : terminalThread ? DEFAULT_TERMINAL_ID : null;
}

/**
 * Hides the header while the native terminal says that the keyboard leaves it almost no rows, as in
 * landscape, so the prompt stays in view. Returns what takes the keys of the native view, and tells
 * whether the key was this one. Only Android sends it, see ForkTerminalRoom.kt.
 */
export function useHeaderRoom(shown: boolean): (key: string) => boolean {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const [tight, setTight] = useState(false);
  // The next terminal view starts with room again.
  if (tight && !shown) setTight(false);
  const hidden = tight && shown;
  useEffect(() => {
    if (!hidden) return;
    navigation.setOptions({ headerShown: false });
    return () => navigation.setOptions({ headerShown: true });
  }, [hidden, navigation]);
  return (key) => {
    if (key !== "fork-tight" && key !== "fork-roomy") return false;
    setTight(key === "fork-tight");
    return true;
  };
}

/** How a terminal ends: the main one of a terminal thread stays on screen with its output. */
export function exitOptions(
  threadRef: ScopedThreadRef,
  terminalId: string,
  leave: () => void,
): { readonly keepEnded: boolean; readonly onExit: () => void } {
  const keepEnded =
    terminalId === DEFAULT_TERMINAL_ID &&
    selectIsTerminalThread(
      appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(threadRef)),
    );
  return { keepEnded, onExit: keepEnded ? () => {} : leave };
}

// A session that did not attach yet reads as closed, at version 0.
const isEnded = ({ status, version }: TerminalSessionState) =>
  status === "error" || (version > 0 && (status === "exited" || status === "closed"));

export interface ForkTerminalThreadView {
  /** The thread's title and its menu, in place of "Terminal". */
  readonly header: {
    readonly text: string;
    readonly menu?: NonNullable<ReturnType<typeof useThreadTitleMenu>>;
  };
  /** The server setting `terminalThreads` is off: the output shows, and nothing goes in. */
  readonly readOnly: boolean;
  /** Grows with each shell the user starts here, so the new shell takes the keyboard. */
  readonly starts: number;
  /** True when the input was for this view, not for the shell. */
  readonly takesInput: (data: string) => boolean;
  readonly menuItems: (items: ReadonlyArray<MenuItem>) => ReadonlyArray<MenuItem>;
  readonly footer: ReactNode;
}

/** The terminal menu as this view shows it. */
export const menuOf = (view: ForkTerminalThreadView | null, items: ReadonlyArray<MenuItem>) =>
  view === null ? items : view.menuItems(items);

/**
 * Fork: what the terminal screen adds while it shows the main terminal of a terminal thread, or
 * null for every other terminal. The thread is named after its first command, its attention counts
 * as seen, and an ended shell stays on screen until the user starts the next one.
 */
export function useForkTerminalThreadView(
  threadRef: ScopedThreadRef,
  terminalId: string,
  session: TerminalSessionState,
): ForkTerminalThreadView | null {
  const { environmentId, threadId } = threadRef;
  const m = useMessages();
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const thread =
    shell !== null && terminalId === DEFAULT_TERMINAL_ID && isTerminalThread(shell) ? shell : null;
  const titleMenu = useThreadTitleMenu(environmentId, thread);
  const enabled = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.settings.terminalThreads === true,
  );
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canRename = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [starting, setStarting] = useState(false);
  const [starts, setStarts] = useState(0);
  const { summary } = session;
  const project = useAtomValue(projectAtomOrNone(environmentId, thread?.projectId));

  const isThread = thread !== null;
  useEffect(() => {
    if (isThread) void visitThread({ environmentId, threadId });
  }, [isThread, environmentId, threadId]);

  // A bell does not update the thread, so attention that the user sees is a visit at its own time.
  const seenAt =
    summary === null || !isThread
      ? undefined
      : (terminalThreadState(summary).failedAt ?? summary.attention?.at);
  const focused = useIsFocused();
  const viewing = useAppForeground() && focused;
  useEffect(() => {
    if (seenAt === undefined || !viewing) return;
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.visit,
      { environmentId, input: { threadId, visitedAt: seenAt } },
      { reportFailure: false },
    );
  }, [environmentId, seenAt, threadId, viewing]);

  const commandTitle =
    thread === null
      ? null
      : terminalThreadCommandTitle({
          title: thread.title,
          command: summary?.command,
          shell: terminalThreadShell(thread.modelSelection.model),
        });
  useEffect(() => {
    if (commandTitle === null || !canRename) return;
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.updateMetadata,
      { environmentId, input: { threadId, title: commandTitle } },
      { reportFailure: false },
    );
  }, [canRename, commandTitle, environmentId, threadId]);

  const ended = isThread && isEnded(session);
  useEffect(() => {
    if (ended) dismissKeyboard();
  }, [ended]);

  if (thread === null) return null;

  const restart = async () => {
    if (starting || project === null || !enabled) return;
    if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
    setStarting(true);
    const launch = terminalThreadLaunch({
      workspaceRoot: project.workspaceRoot,
      worktreePath: thread.worktreePath ?? null,
    });
    const wanted = terminalThreadShell(thread.modelSelection.model);
    const result = await runAtomCommand(
      appAtomRegistry,
      terminalEnvironment.open,
      {
        environmentId,
        input: {
          threadId,
          terminalId: DEFAULT_TERMINAL_ID,
          cwd: launch.cwd,
          worktreePath: launch.worktreePath,
          env: { ...launch.env },
          ...(wanted === undefined ? {} : { shell: wanted }),
        },
      },
      { reportFailure: false },
    );
    setStarting(false);
    if (result._tag === "Success") setStarts((count) => count + 1);
    else {
      alert(
        mNow(msg("Could not start the shell")),
        mNow(msg("Check the connection and try again.")),
      );
    }
  };

  return {
    header: { text: thread.title, ...(titleMenu === undefined ? {} : { menu: titleMenu }) },
    readOnly: !enabled,
    starts,
    takesInput: (data) => {
      if (!enabled) return true;
      if (!ended) return false;
      if (/[\r\n]/.test(data)) void restart();
      return true;
    },
    menuItems: (items) => [
      // The thread owns this terminal, and it has no prompt that output could go to.
      ...items.filter(
        (item) => item.id !== "terminal-close" && item.id !== "terminal-attach-output",
      ),
      {
        id: "terminal-thread-copy-link",
        title: m(msg("Copy thread link")),
        icon: "link",
        onPress: () => copyText(formatThreadLink(threadRef, thread.title)),
      },
    ],
    footer: !enabled ? (
      <EndedBar
        text={m(
          msg("Terminal threads are off on this machine. You can read the output, but not type."),
        )}
      />
    ) : ended ? (
      <EndedBar
        text={
          session.status === "error"
            ? m(msg("The shell did not start. The terminal shows why."))
            : m(msg("The shell exited."))
        }
      >
        {canOperate ? (
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              compact
              tone="primary"
              label={starting ? m(msg("Starting…")) : m(msg("Start a new shell"))}
              disabled={starting}
              onPress={() => void restart()}
            />
            {canRename ? <ShellPicker thread={thread} /> : null}
          </View>
        ) : null}
      </EndedBar>
    ) : null,
  };
}

/** The shell of a terminal thread is its model. A change applies to the next shell that starts. */
function ShellPicker(props: { readonly thread: EnvironmentThreadShell }) {
  const { thread } = props;
  const { environmentId } = thread;
  const m = useMessages();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const shells = terminalShellOptions(providers ?? []);
  const current =
    terminalThreadShell(thread.modelSelection.model) ??
    shells.find((shell) => shell.isDefault === true)?.slug;
  if (shells.length < 2) return null;
  const pick = async () => {
    const index = await chooseOption(
      m(msg({ context: "terminal program such as zsh" })`Shell`),
      shells.map((shell) => ({ title: shell.name, selected: shell.slug === current })),
    );
    const chosen = shells[index];
    if (chosen === undefined || chosen.slug === current) return;
    void runAtomCommand(appAtomRegistry, threadEnvironment.updateMetadata, {
      environmentId,
      input: {
        threadId: thread.id,
        modelSelection: { instanceId: TERMINAL_THREAD_INSTANCE_ID, model: chosen.slug },
      },
    });
  };
  return <Button compact label={current ?? ""} icon="terminal" onPress={() => void pick()} />;
}

function EndedBar(props: { readonly text: string; readonly children?: ReactNode }) {
  const theme = useTheme();
  const bottom = useBottomInset();
  return (
    <View
      layout={{
        alignItems: "center",
        gap: 10,
        paddingTop: 12,
        paddingBottom: bottom + 12,
        paddingLeft: 16,
        paddingRight: 16,
      }}
      style={{ background: theme.screen }}
    >
      <Text fontSize={14} color={theme.muted} textAlign="center" numberOfLines={0}>
        {props.text}
      </Text>
      {props.children}
    </View>
  );
}
