import { useAtomValue } from "@effect/atom-react";
import {
  describeSidebarTabs,
  type DescribedSidebarTab,
  openTabShowsThread,
} from "@t3tools/client-runtime/fork/sidebarTabView";
import { upNextThreadKey } from "@t3tools/client-runtime/fork/upNext";
import type { SidebarTabStatusKind } from "@t3tools/client-runtime/state/sidebarTabs";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { Text, View } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import { listedThreadsAtom, threadRuleContextAtom } from "../../state/forkListedThreads.ts";
import {
  openSidebarTabAtom,
  selectSidebarTab,
  sidebarTabsAtom,
  sidebarTabsBlockAtom,
} from "../../state/forkSidebarTabs.ts";
import { ForkTabIcon } from "../../ui/ForkTabIcon.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { ChipRow } from "../../ui/MenuChips.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { upNextAtom } from "../upNext/forkUpNextState.ts";
import { handleTabMenu, tabMenu } from "./forkTabActions.ts";

type Tab = Omit<DescribedSidebarTab<never>, "openThreads">;

/** The threads that Up next lists, or null while it is off. */
const waitingAtom = Atom.map(upNextAtom, ({ snapshot }) => snapshot?.waiting ?? null);
const openTabIdAtom = Atom.map(openSidebarTabAtom, ({ tabId }) => tabId);
const heldAtom = Atom.map(openSidebarTabAtom, ({ held }) => held);

const sameTabs = (left: ReadonlyArray<Tab>, right: ReadonlyArray<Tab>) =>
  left.length === right.length &&
  left.every((tab, index) => {
    const other = right[index]!;
    return (Object.keys(tab) as Array<keyof Tab>).every((key) => tab[key] === other[key]);
  });

/** What the bar shows. A tap on a tab does not work it out again. */
const tabItemsAtom = Atom.make((get): ReadonlyArray<Tab> => {
  const tabs = get(sidebarTabsAtom);
  if (tabs === null) return [];
  const { settings, compiled } = tabs;
  const context = get(threadRuleContextAtom);
  const held = get(heldAtom);
  const waiting = get(waitingAtom);
  const listed = waiting === null ? null : new Set(waiting);
  return describeSidebarTabs({
    threads: get(listedThreadsAtom),
    settings,
    compiled,
    now: context.now,
    showsThread: (tabId, thread) =>
      openTabShowsThread({ tabId, held }, thread, { compiled, context }),
  }).map(({ openThreads, waitingCount, ...tab }) => ({
    ...tab,
    waitingCount:
      listed === null
        ? waitingCount
        : openThreads.filter((thread) => listed.has(upNextThreadKey(thread))).length,
  }));
}).pipe(Atom.withEquality(sameTabs), Atom.withLabel("nitro:fork:tab-items"));

/** The icons and colors of the rows of threads. */
const STATUS: Record<SidebarTabStatusKind, readonly [string, (theme: Theme) => string]> = {
  approval: ["exclamationmark.shield.fill", (theme) => theme.warningForeground],
  input: ["questionmark.circle.fill", (theme) => theme.input],
  failed: ["exclamationmark.circle.fill", (theme) => theme.danger],
  limited: ["exclamationmark.circle.fill", (theme) => theme.warningForeground],
  woke: ["alarm.fill", (theme) => theme.working],
  done: ["checkmark.circle.fill", (theme) => theme.done],
  working: ["circle.dashed", (theme) => theme.working],
  waiting: ["circle.dashed.inset.filled", (theme) => theme.muted],
};

const HEIGHT = 32;
const CHIP_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "center",
  gap: 6,
  height: HEIGHT,
  minWidth: 44,
  paddingLeft: 12,
  paddingRight: 12,
  borderWidth: 1,
} as const;

function TabChip(props: { readonly tab: Tab; readonly isOpen: boolean }) {
  const { tab, isOpen } = props;
  const { id, name, waitingCount } = tab;
  const theme = useTheme();
  const m = useMessages();
  const color = isOpen ? theme.primaryForeground : theme.muted;
  const status = tab.status === null ? null : STATUS[tab.status];
  // A tab with neither a name nor an icon still shows something.
  const showsName = tab.showName;
  const icon = tab.icon === "none" && !showsName ? undefined : tab.icon;
  const count = m(
    msg`${plural({ count: waitingCount }, { one: part`${{ count: waitingCount }} thread waits`, other: part`${{ count: waitingCount }} threads wait` })}`,
  );
  const label = isOpen ? m(msg`Tab ${{ name }}, open`) : m(msg`Tab ${{ name }}`);
  return (
    <View
      layout={CHIP_LAYOUT}
      style={{
        background: isOpen ? theme.primary : theme.glassFallback,
        borderColor: isOpen ? theme.primary : theme.inputBorder,
        cornerRadius: HEIGHT / 2,
      }}
    >
      {status === null ? (
        <ForkTabIcon icon={icon} size={15} color={color} />
      ) : (
        <Icon name={status[0]} size={15} color={isOpen ? color : status[1](theme)} />
      )}
      {showsName ? (
        <Text fontSize={13} fontWeight="medium" color={color} numberOfLines={1}>
          {name}
        </Text>
      ) : null}
      {waitingCount > 0 ? (
        <Text fontSize={13} fontWeight="bold" color={color}>
          {String(waitingCount)}
        </Text>
      ) : null}
      <TabMenu
        tab={tab}
        accessibilityTitle={waitingCount > 0 ? `${label}, ${count}` : label}
        onPress={() => selectSidebarTab(id)}
      />
    </View>
  );
}

/** Opens on a tap, or with `onPress` when the tab is held. */
function TabMenu(props: {
  readonly tab: Tab;
  readonly accessibilityTitle: string;
  readonly onPress?: () => void;
}) {
  const m = useMessages();
  const tabs = useAtomValue(sidebarTabsAtom);
  return tabs === null ? null : <SourceTabMenu {...props} tabs={tabs} m={m} />;
}

function SourceTabMenu(
  props: Parameters<typeof TabMenu>[0] & {
    readonly tabs: NonNullable<Atom.Type<typeof sidebarTabsAtom>>;
    readonly m: MessageResolver;
  },
) {
  const { id, name } = props.tab;
  const { environmentId, settings } = props.tabs;
  const block = useAtomValue(sidebarTabsBlockAtom(environmentId));
  return (
    <MenuOverlay
      items={tabMenu(id, settings.tabs, block, props.m).map((entry) => ({
        subtitle: "",
        group: "",
        on: false,
        ...entry,
      }))}
      accessibilityTitle={props.accessibilityTitle}
      onSelect={(action) => handleTabMenu(environmentId, { id, name }, action)}
      {...(props.onPress === undefined ? {} : { onPress: props.onPress })}
    />
  );
}

/** Fork: the sidebar tabs above the Chats list, while a machine has them on for the phone. */
export function ForkTabBar(props: { readonly visible: boolean }) {
  const theme = useTheme();
  const m = useMessages();
  const tabs = useAtomValueWhileVisible(tabItemsAtom, props.visible);
  const openId = useAtomValueWhileVisible(openTabIdAtom, props.visible);
  // The header of iOS lies over the page. On Android it stands above it.
  const { top } = useSafeArea(...(Platform.OS === "ios" ? ["top" as const] : []));
  const open = tabs.find((tab) => tab.id === openId);
  if (open === undefined) return null;
  return (
    <View layout={{ paddingTop: top }}>
      <ChipRow inset={20} anchor={{ type: "chip", key: `.$${open.id}`, alignment: 0.5 }}>
        {[
          ...tabs.map((tab) => <TabChip key={tab.id} tab={tab} isOpen={tab === open} />),
          <View key="fork:edit" layout={{ ...CHIP_LAYOUT, borderWidth: 0 }}>
            <Icon name="slider.horizontal.3" size={16} color={theme.iconMuted} />
            <TabMenu tab={open} accessibilityTitle={m(msg("Edit tabs"))} />
          </View>,
        ]}
      </ChipRow>
    </View>
  );
}
