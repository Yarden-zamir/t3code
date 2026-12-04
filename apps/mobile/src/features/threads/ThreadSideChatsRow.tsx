import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { T, useGT } from "gt-react-native";
import { Platform, Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { useSideChats } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadListActions } from "../home/useThreadListActions";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

/**
 * The thread's side chats. Each opens as a normal thread, so its approvals and questions can be
 * answered from the phone; a long press opens one as a full thread or deletes it.
 */
export function ThreadSideChatsRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const sideChats = useSideChats({ environmentId: props.environmentId, threadId: props.threadId });
  const openLinkedThread = useOpenLinkedThread();
  const { confirmDeleteThread } = useThreadListActions();
  const promote = useAtomCommand(threadEnvironment.promoteSideChat, { reportFailure: false });
  const gt = useGT();
  // One-way: the side chat becomes a listed thread that stays when its parent goes.
  const openAsThread = async (sideChat: EnvironmentThreadShell) => {
    const result = await promote({
      environmentId: props.environmentId,
      input: { threadId: sideChat.id },
    });
    if (result._tag === "Success") {
      openLinkedThread({ environmentId: props.environmentId, threadId: sideChat.id });
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not open the side chat as a thread`,
        errorDisplayMessage(squashAtomCommandFailure(result)),
      );
    }
  };
  if (sideChats.length === 0) return null;
  return (
    <View
      className={cn(
        "flex-row items-center gap-2 py-2 pl-4",
        Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
      )}
    >
      <SymbolView
        name="bubble.left.and.bubble.right"
        size={12}
        tintColorClassName="accent-foreground-muted"
      />
      <Text className="text-xs text-foreground-muted">
        <T>Side chats</T>
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-1">
        <View className="flex-row gap-1 pr-4">
          {sideChats.map((sideChat) => {
            const needs =
              sideChat.hasPendingApprovals || sideChat.pendingSubagentRequest === "approval"
                ? "approval"
                : sideChat.hasPendingUserInput || sideChat.pendingSubagentRequest
                  ? "input"
                  : null;
            return (
              <Menu
                key={sideChat.id}
                shouldOpenOnLongPress
                title={sideChat.title}
                actions={[
                  {
                    id: "open-as-thread",
                    title: gt`Open as thread`,
                    subtitle: gt`Moves it to the thread list. You cannot undo this.`,
                    image: "arrow.up.forward.square",
                    ...(sideChat.latestUserMessageAt === null
                      ? { attributes: { disabled: true } }
                      : {}),
                  },
                  {
                    id: "delete",
                    title: gt`Delete side chat`,
                    image: "trash",
                    attributes: { destructive: true },
                  },
                ]}
                onPressAction={({ nativeEvent }) => {
                  if (nativeEvent.event === "delete") confirmDeleteThread(sideChat);
                  if (nativeEvent.event === "open-as-thread") void openAsThread(sideChat);
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    needs === null
                      ? gt`Open side chat ${{ title: sideChat.title }}`
                      : needs === "approval"
                        ? gt`Open side chat ${{ title: sideChat.title }}, needs approval`
                        : gt`Open side chat ${{ title: sideChat.title }}, needs input`
                  }
                  className="max-w-48 flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1"
                  accessibilityActions={[
                    { name: "open-as-thread", label: gt`Open as thread` },
                    { name: "delete", label: gt`Delete side chat` },
                  ]}
                  onAccessibilityAction={(event) => {
                    if (event.nativeEvent.actionName === "delete") confirmDeleteThread(sideChat);
                    if (event.nativeEvent.actionName === "open-as-thread")
                      void openAsThread(sideChat);
                  }}
                  onPress={() =>
                    openLinkedThread({ environmentId: props.environmentId, threadId: sideChat.id })
                  }
                >
                  {needs === null ? null : (
                    <View
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        needs === "approval"
                          ? "bg-warning-foreground"
                          : "bg-adaptive-indigo-600-300",
                      )}
                    />
                  )}
                  <Text className="shrink text-xs text-foreground" numberOfLines={1}>
                    {sideChat.title}
                  </Text>
                </Pressable>
              </Menu>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}
