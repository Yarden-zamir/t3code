import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { messagePinKey, unpinMessagePatch } from "@t3tools/shared/messagePins";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { DetailRoutes } from "../../routes.ts";
import { workspaceConnections } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { allPinsAtom, type EnvironmentMessagePin, writePins } from "./ForkMessagePin.tsx";

/** Fork: the pinned messages of a thread, or of every machine. A tap opens the thread there. */
export function ForkPinnedMessagesScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const from = useRoute().params as DetailRoutes["ForkPinnedMessages"];
  const all = useAtomValue(allPinsAtom);
  const environments = useAtomValue(workspaceConnections.environmentsAtom);
  const pins =
    from === undefined
      ? all
      : all.filter(
          ({ environmentId, pin }) =>
            environmentId === from.environmentId && pin.threadId === from.threadId,
        );
  const open = ({ environmentId, pin }: EnvironmentMessagePin) => {
    const { threadId } = pin;
    requestThreadMessageJump(
      scopedThreadKey(scopeThreadRef(environmentId, threadId)),
      pin.messageId,
    );
    // The thread is right below this page.
    if (from !== undefined) navigation.goBack();
    else openAppLink({ kind: "thread", environmentId, threadId });
  };
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: m(msg("Pinned messages")) }} />
      <ScrollPage lazy paddingHorizontal={8} paddingTop={8} paddingBottom={24}>
        {pins.length === 0 ? (
          <Text
            fontSize={14}
            color={theme.muted}
            textAlign="center"
            numberOfLines={0}
            layout={{ paddingTop: 24, paddingLeft: 12, paddingRight: 12 }}
          >
            {m(msg("No pinned messages. Pin one with the pin button of a message."))}
          </Text>
        ) : (
          pins.map((entry) => (
            <PinRow
              key={`${entry.environmentId}:${messagePinKey(entry.pin.threadId, entry.pin.messageId)}`}
              entry={entry}
              machine={
                environments.length > 1
                  ? environments.find(({ environmentId }) => environmentId === entry.environmentId)
                      ?.environmentLabel
                  : undefined
              }
              onOpen={open}
            />
          ))
        )}
      </ScrollPage>
    </View>
  );
}

function PinRow(props: {
  readonly entry: EnvironmentMessagePin;
  readonly machine: string | undefined;
  readonly onOpen: (entry: EnvironmentMessagePin) => void;
}) {
  const { entry, machine } = props;
  const { environmentId, pin } = entry;
  const theme = useTheme();
  const m = useMessages();
  const shell = useAtomValue(
    environmentThreadShells.quietThreadShellAtom(scopeThreadRef(environmentId, pin.threadId)),
  );
  const title = shell?.title.trim() || pin.threadTitle || m(msg("Thread"));
  return (
    <Pressable
      onPress={() => props.onOpen(entry)}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 56,
        paddingLeft: 12,
        paddingTop: 10,
        paddingBottom: 10,
      }}
    >
      <View layout={{ flex: 1, gap: 3 }}>
        <Text fontSize={15} color={theme.foreground} numberOfLines={2}>
          {pin.excerpt || m(msg("Message"))}
        </Text>
        <View layout={{ flexDirection: "row", gap: 6 }}>
          <Text fontSize={13} color={theme.muted} numberOfLines={1} layout={{ flexShrink: 1 }}>
            {machine === undefined ? title : `${title} · ${machine}`}
          </Text>
          <RelativeTimeText timestamp={pin.pinnedAt} fontSize={13} color={theme.muted} />
        </View>
        {shell === null ? (
          <Text fontSize={13} color={theme.muted} numberOfLines={1}>
            {m(msg("Not in the thread list. It can be archived or deleted."))}
          </Text>
        ) : null}
      </View>
      <Pressable
        onPress={() => writePins(environmentId, unpinMessagePatch(pin))}
        accessibilityTitle={m(msg("Unpin message"))}
        layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
      >
        <Icon name="pin.slash" size={17} color={theme.iconMuted} />
      </Pressable>
    </Pressable>
  );
}
