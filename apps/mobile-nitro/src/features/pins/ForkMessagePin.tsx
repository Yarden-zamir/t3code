/** Fork: message pins. The server setting `pinnedMessages` holds them, so all clients show the same. */
import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { MessagePin, PinnedMessages } from "@t3tools/contracts/forkSettings";
import {
  messagePinExcerpt,
  messagePinKey,
  type MessagePinsPatch,
  messagePinsNewestFirst,
  pinMessagePatch,
  unpinMessagePatch,
} from "@t3tools/shared/messagePins";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { memo } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import { openTabDetail } from "../../navigation/rootNavigation.ts";
import { environmentCatalog } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic } from "../../ui/uikit.ts";

/** The pins of a machine, or null while it has them off for the phone. */
const pinsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): PinnedMessages | null => {
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    return settings?.mobileMessagePins === true ? settings.pinnedMessages : null;
  }),
);

export interface EnvironmentMessagePin {
  readonly environmentId: EnvironmentId;
  readonly pin: MessagePin;
}

/** The pins of every machine of this phone, the newest first. */
export const allPinsAtom = Atom.make((get): ReadonlyArray<EnvironmentMessagePin> =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))]
    .flatMap((environmentId) =>
      messagePinsNewestFirst(get(pinsAtom(environmentId)) ?? {}).map((pin) => ({
        environmentId,
        pin,
      })),
    )
    .sort((left, right) => right.pin.pinnedAt.localeCompare(left.pin.pinnedAt)),
);
const hasPinsAtom = Atom.map(allPinsAtom, (pins) => pins.length > 0);

export function writePins(environmentId: EnvironmentId, patch: MessagePinsPatch): void {
  const title = mNow(msg("Pins not saved"));
  if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) {
    alert(title, mNow(msg("This phone may not change the settings of this machine.")));
    return;
  }
  const input = { patch: { pinnedMessages: patch } };
  const target = { environmentId, input };
  void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, target, {
    reportFailure: false,
  }).then((result) => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    alert(
      title,
      error instanceof Error ? error.message : mNow(msg("Try reconnecting and saving again.")),
    );
  });
}

function togglePin(threadRef: ScopedThreadRef, messageId: MessageId, text: string): void {
  const { environmentId, threadId } = threadRef;
  const shell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(threadRef));
  const pin: MessagePin = {
    threadId,
    messageId,
    pinnedAt: new Date().toISOString(),
    excerpt: messagePinExcerpt(text),
    threadTitle: shell?.title ?? "",
  };
  const result = pinMessagePatch(appAtomRegistry.get(pinsAtom(environmentId)) ?? {}, pin);
  if (result._tag === "Full") {
    alert(
      mNow(msg("Pins not saved")),
      mNow(msg("This machine has the most pins that it keeps. Unpin a message first.")),
    );
    return;
  }
  impactHaptic();
  writePins(environmentId, result._tag === "Patch" ? result.patch : unpinMessagePatch(pin));
}

const BUTTON_LAYOUT = {
  width: 30,
  height: 30,
  alignItems: "center",
  justifyContent: "center",
} as const;

/** Beside the copy button of a message. A pinned message keeps its pin in the accent color. */
export const ForkPinButton = memo(function ForkPinButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
  readonly text: string;
}) {
  const { threadRef, messageId, text } = props;
  const theme = useTheme();
  const m = useMessages();
  const key = messagePinKey(threadRef.threadId, messageId);
  const isPinned = useAtomValue(pinsAtom(threadRef.environmentId), (pins) =>
    pins === null ? null : pins[key] !== undefined,
  );
  if (isPinned === null) return null;
  return (
    <Pressable
      onPress={() => togglePin(threadRef, messageId, text)}
      accessibilityTitle={isPinned ? m(msg("Unpin message")) : m(msg("Pin message"))}
      layout={BUTTON_LAYOUT}
      style={{ cornerRadius: 15, ...(isPinned ? { background: theme.iconTile } : {}) }}
    >
      <Icon name="pin" size={13} color={isPinned ? theme.primaryText : theme.iconSubtle} />
    </Pressable>
  );
});

/** "Pinned messages" in the header menu of Chats, while one pin or more exists. */
export function useForkPinsMenu(visible: boolean) {
  const m = useMessages();
  const hasPins = useAtomValueWhileVisible(hasPinsAtom, visible);
  if (!hasPins) return {};
  const title = m(msg("Pinned messages"));
  const onPress = () => openTabDetail("Chats", "ForkPinnedMessages");
  // Android puts the rows of `menus` under "More options".
  return {
    menus: [
      { id: "pins", title, icon: "pin", items: [{ id: "fork-pins", title, icon: "pin", onPress }] },
    ],
  };
}

const isPinOf = (threadId: ThreadId) => (pin: MessagePin) => pin.threadId === threadId;

/** "Pinned messages" in the menu of a thread that has some. */
export function useForkPinsEntry({ environmentId, threadId }: ScopedThreadRef) {
  const m = useMessages();
  const count = useAtomValue(
    pinsAtom(environmentId),
    (pins) => Object.values(pins ?? {}).filter(isPinOf(threadId)).length,
  );
  if (count === 0) return [];
  return [
    {
      id: "fork-pins",
      title: m(msg("Pinned messages")),
      icon: "pin",
      onPress: () => openTabDetail("Chats", "ForkPinnedMessages", { environmentId, threadId }),
    },
  ];
}
