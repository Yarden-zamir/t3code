import { useAtomValue } from "@effect/atom-react";
import { SIDEBAR_TAB_ICON_IDS } from "@t3tools/client-runtime/fork/sidebarTabIcons";
import {
  DEFAULT_SIDEBAR_TAB_ID,
  DEFAULT_SIDEBAR_TAB_NAME,
} from "@t3tools/client-runtime/state/sidebarTabs";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SidebarTab } from "@t3tools/contracts/sidebarTabs";
import { msg, part, plural } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import {
  sidebarTabsBlockAtom,
  editSidebarTabs,
  sidebarTabsAtom,
} from "../../state/forkSidebarTabs.ts";
import { Button } from "../../ui/Button.tsx";
import { ForkTabIcon } from "../../ui/ForkTabIcon.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ToggleRow } from "../settings/controls.tsx";
import { deleteTab } from "./forkTabActions.ts";

const TILE = { width: 44, height: 44, justifyContent: "center", alignItems: "center" } as const;
const SAVE_NAME_AFTER_MS = 600;

type Look = { readonly icon?: string; readonly showName?: boolean };

/** Fork: the name and the icon of a sidebar tab. Each change saves at once, as on the desktop. */
export function ForkSidebarTabScreen() {
  const { environmentId, tabId } = useRoute().params as DetailRoutes["ForkSidebarTab"];
  const m = useMessages();
  const theme = useTheme();
  const tabs = useAtomValue(sidebarTabsAtom);
  // Another machine can keep the tabs now. This page is about the ones that it opened with.
  const settings = tabs?.environmentId === environmentId ? tabs.settings : undefined;
  const tab = settings?.tabs.find(({ id }) => id === tabId);
  if (settings === undefined || (tab === undefined && tabId !== DEFAULT_SIDEBAR_TAB_ID)) {
    return (
      <ScrollPage paddingHorizontal={20} paddingTop={24} paddingBottom={32}>
        <Text fontSize={15} color={theme.muted} numberOfLines={0}>
          {m(msg("This tab no longer exists, or its machine has the tabs for the phone off."))}
        </Text>
      </ScrollPage>
    );
  }
  return (
    <TabEditor
      key={tabId}
      environmentId={environmentId}
      tabId={tabId}
      tab={tab ?? null}
      look={tab ?? settings.defaultTab}
    />
  );
}

/** `tab` is null for the first tab, which has no rules and stays. */
function TabEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly tabId: string;
  readonly tab: SidebarTab | null;
  readonly look: Partial<Pick<SidebarTab, "name" | "icon" | "showName">>;
}) {
  const { environmentId, tabId, tab, look } = props;
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const block = useAtomValue(sidebarTabsBlockAtom(environmentId));
  const canEdit = block === null;
  const [savedName] = useState(look.name ?? "");
  const change = (look: Look) =>
    void editSidebarTabs(environmentId, { type: "look", tabId, ...look });
  const rename = (text: string) => {
    const name = text.trim() || null;
    // Without a name, the first tab has its usual one. Another tab keeps the one it has.
    if (name === null && tab !== null) return;
    void editSidebarTabs(environmentId, { type: "rename", tabId, name });
  };
  const queueName = useSaveLater(rename);
  const picked = look.icon ?? "dot";
  const ruleCount = tab?.rules.length ?? 0;
  const tile = (id: string, label: string, icon: (color: string) => ReactNode) => (
    <Pressable
      key={id}
      disabled={!canEdit}
      onPress={() => change({ icon: id })}
      accessibilityTitle={picked === id ? m(msg`${{ title: label }} (selected)`) : label}
      layout={TILE}
      style={{ cornerRadius: 12, ...(picked === id ? { background: theme.primary } : {}) }}
    >
      {icon(picked === id ? theme.primaryForeground : theme.foreground)}
    </Pressable>
  );
  return (
    <ScrollPage lazy gap={16} paddingHorizontal={20} paddingTop={16} paddingBottom={32}>
      <View
        layout={{ paddingLeft: 12, paddingRight: 12 }}
        style={{ background: theme.inputBackground, cornerRadius: 12 }}
      >
        <TextInput
          layout={{ height: 48 }}
          placeholder={tab === null ? DEFAULT_SIDEBAR_TAB_NAME : m(msg("Tab name"))}
          defaultValue={savedName}
          onTextChanged={({ text }) => queueName(text)}
        />
      </View>
      <View layout={{ flexDirection: "row", flexWrap: "wrap" }}>
        {SIDEBAR_TAB_ICON_IDS.map((id) =>
          // The names of icons are English, as in the editor of a thread group.
          tile(id, id, (color) => <ForkTabIcon icon={id} size={22} color={color} />),
        )}
        {tile("none", m(msg("No icon")), (color) => (
          <Icon name="xmark" size={16} color={color} />
        ))}
      </View>
      <GroupedSection
        {...(ruleCount === 0
          ? {}
          : {
              footer: m(
                msg`${plural({ count: ruleCount }, { one: part`This tab has ${{ count: ruleCount }} rule.`, other: part`This tab has ${{ count: ruleCount }} rules.` })} Edit rules on web or desktop.`,
              ),
            })}
      >
        <ToggleRow
          title={m(msg("Show the name on the tab"))}
          value={look.showName !== false}
          disabled={!canEdit}
          onChange={(showName) => change({ showName })}
        />
      </GroupedSection>
      {block === null ? null : (
        <Text fontSize={14} color={theme.muted} numberOfLines={0}>
          {m(block)}
        </Text>
      )}
      {tab === null ? null : (
        <Button
          fullWidth
          tone="danger"
          label={m(msg("Delete tab"))}
          disabled={!canEdit}
          onPress={() =>
            void deleteTab(environmentId, tab.id, tab.name).then((deleted) => {
              if (deleted) navigation.goBack();
            })
          }
        />
      )}
    </ScrollPage>
  );
}

/** Saves a pause after the last key, and at once when the page closes. */
function useSaveLater(save: (text: string) => void) {
  const latest = useRef(save);
  const waiting = useRef<{ text: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => {
    latest.current = save;
  });
  useEffect(
    () => () => {
      if (waiting.current === null) return;
      clearTimeout(waiting.current.timer);
      latest.current(waiting.current.text);
    },
    [],
  );
  return (text: string) => {
    if (waiting.current !== null) clearTimeout(waiting.current.timer);
    const timer = setTimeout(() => {
      waiting.current = null;
      latest.current(text);
    }, SAVE_NAME_AFTER_MS);
    waiting.current = { text, timer };
  };
}
