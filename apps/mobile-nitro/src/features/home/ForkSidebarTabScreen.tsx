import { useAtomValue } from "@effect/atom-react";
import {
  SIDEBAR_TAB_ICON_IDS,
  type SidebarTabIconId,
} from "@t3tools/client-runtime/fork/sidebarTabIcons";
import {
  DEFAULT_SIDEBAR_TAB_ID,
  DEFAULT_SIDEBAR_TAB_NAME,
  updateSidebarDefaultTab,
  updateSidebarTab,
} from "@t3tools/client-runtime/state/sidebarTabs";
import type { SidebarTab } from "@t3tools/contracts/sidebarTabs";
import { msg, type Msg, part, plural } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import {
  canEditSidebarTabsAtom,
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

const ICON_LABELS: Record<SidebarTabIconId, string | Msg> = {
  dot: msg("Dot"),
  star: msg({ context: "icon of a tab" })`Star`,
  heart: msg({ context: "icon of a tab" })`Heart`,
  bolt: msg({ context: "icon of a tab" })`Lightning`,
  flame: msg({ context: "icon of a tab" })`Flame`,
  sparkles: msg({ context: "icon of a tab" })`Sparkles`,
  rocket: msg({ context: "icon of a tab" })`Rocket`,
  bug: msg({ context: "icon of a tab" })`Bug`,
  wrench: msg({ context: "icon of a tab" })`Wrench`,
  code: msg({ context: "icon of a tab" })`Code`,
  terminal: msg({ context: "icon of a tab" })`Terminal`,
  bot: msg({ context: "icon of a tab" })`Robot`,
  branch: msg({ context: "icon of a tab" })`Branch`,
  eye: msg({ context: "icon of a tab" })`Eye`,
  clock: msg({ context: "icon of a tab" })`Clock`,
  calendar: msg({ context: "icon of a tab" })`Calendar`,
  bell: msg({ context: "icon of a tab" })`Bell`,
  flag: msg({ context: "icon of a tab" })`Flag`,
  bookmark: msg({ context: "icon of a tab" })`Bookmark`,
  tag: msg({ context: "icon of a tab" })`Tag`,
  inbox: msg({ context: "icon of a tab" })`Inbox`,
  archive: msg({ context: "icon of a tab" })`Archive box`,
  folder: msg({ context: "icon of a tab" })`Folder`,
  layers: msg({ context: "icon of a tab" })`Layers`,
  box: msg({ context: "icon of a tab" })`Box`,
  briefcase: msg({ context: "icon of a tab" })`Briefcase`,
  home: msg({ context: "icon of a tab" })`House`,
  book: msg({ context: "icon of a tab" })`Book`,
  globe: msg({ context: "icon of a tab" })`Globe`,
  cloud: msg({ context: "icon of a tab" })`Cloud`,
  server: msg({ context: "icon of a tab" })`Server`,
  database: msg({ context: "icon of a tab" })`Database`,
  shield: msg({ context: "icon of a tab" })`Shield`,
};
const TILE = { width: 44, height: 44, justifyContent: "center", alignItems: "center" } as const;
const SAVE_NAME_AFTER_MS = 600;

type Look = Pick<SidebarTab, "icon" | "showName">;

/** Fork: the name and the icon of a sidebar tab. Each change saves at once, as on the desktop. */
export function ForkSidebarTabScreen() {
  const { tabId } = useRoute().params as DetailRoutes["ForkSidebarTab"];
  const m = useMessages();
  const theme = useTheme();
  const settings = useAtomValue(sidebarTabsAtom)?.settings;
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
  return <TabEditor key={tabId} tab={tab ?? null} look={tab ?? settings.defaultTab} />;
}

/** `tab` is null for the first tab, which has no rules and stays. */
function TabEditor(props: {
  readonly tab: SidebarTab | null;
  readonly look: Look & { readonly name?: string | undefined };
}) {
  const { tab, look } = props;
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const canEdit = useAtomValue(canEditSidebarTabsAtom);
  const [savedName] = useState(look.name ?? "");
  const change = (patch: Look) =>
    void editSidebarTabs((current) =>
      tab === null
        ? updateSidebarDefaultTab(current, (first) => ({ ...first, ...patch }))
        : updateSidebarTab(current, tab.id, (saved) => ({ ...saved, ...patch })),
    );
  const rename = (text: string) => {
    const name = text.trim();
    void editSidebarTabs((current) => {
      if (tab !== null)
        return name === ""
          ? current
          : updateSidebarTab(current, tab.id, (saved) => ({ ...saved, name }));
      // Without a name, the first tab has its usual one.
      return updateSidebarDefaultTab(current, ({ name: _, ...first }) =>
        name === "" ? first : { ...first, name },
      );
    });
  };
  const queueName = useSaveLater(rename);
  const picked = look.icon ?? "dot";
  const ruleCount = tab?.rules.length ?? 0;
  const tile = (id: string, label: string, icon: ReactNode) => (
    <Pressable
      key={id}
      disabled={!canEdit}
      onPress={() => change({ icon: id })}
      accessibilityTitle={picked === id ? m(msg`${{ title: label }} (selected)`) : label}
      layout={TILE}
      style={{ cornerRadius: 12, ...(picked === id ? { background: theme.subtleStrong } : {}) }}
    >
      {icon}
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
          tile(
            id,
            m(ICON_LABELS[id]),
            <ForkTabIcon icon={id} size={22} color={theme.foreground} />,
          ),
        )}
        {tile("none", m(msg("No icon")), <Icon name="xmark" size={16} color={theme.muted} />)}
      </View>
      <GroupedSection
        {...(ruleCount === 0
          ? {}
          : {
              footer: m(
                msg`${plural({ count: ruleCount }, { one: part`This tab has ${{ count: ruleCount }} rule.`, other: part`This tab has ${{ count: ruleCount }} rules.` })} Change them on web or desktop.`,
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
      {canEdit ? null : (
        <Text fontSize={14} color={theme.muted} numberOfLines={0}>
          {m(
            msg(
              "The machine that keeps the tabs is not connected, or this phone may not change it.",
            ),
          )}
        </Text>
      )}
      {tab === null ? null : (
        <Button
          fullWidth
          tone="text"
          label={m(msg("Delete tab"))}
          disabled={!canEdit}
          onPress={() =>
            void deleteTab(tab.id, tab.name).then((deleted) => {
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
