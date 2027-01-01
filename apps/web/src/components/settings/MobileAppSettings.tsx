import {
  MobileNewThreadProject,
  type MobileNewThreadProject as MobileNewThreadProjectValue,
} from "@t3tools/contracts/forkSettings";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { ScopedSettingReset, ScopedSwitchRow } from "./ForkSwitchRow";

const NEW_THREAD_LABELS = {
  picker: "Choose a project",
  last: "Last project",
  none: "No project",
} satisfies Record<MobileNewThreadProjectValue, string>;

export function MobilePublishedThemesSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="mobilePublishedThemes"
      id="mobile-published-themes"
      description="The mobile app follows the themes of this server: it offers the published themes, with their colors and text font, and takes the default theme."
      resetLabel="Reset themes on mobile to default"
    />
  );
}

export function MobileMessagePinsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="mobileMessagePins"
      id="mobile-message-pins"
      description="Messages in the mobile app get a pin button beside the copy button, and Chats lists the pinned messages. The desktop and web app show the same pins."
      resetLabel="Reset message pins on mobile to default"
    />
  );
}

export function MobileNewThreadProjectSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["mobileNewThreadProject"]);
  return (
    <SettingsRow
      {...searchableSetting("mobile-new-thread-project")}
      serverScoped
      settingKeys={["mobileNewThreadProject"]}
      description="What New thread opens in the mobile app: the project list, a draft in the project of the last new thread on the phone, or a draft without a project."
      resetAction={
        <ScopedSettingReset
          setting="mobileNewThreadProject"
          label="Reset new thread on mobile to default"
        />
      }
      control={
        <Select
          value={mixed ? null : settings.mobileNewThreadProject}
          onValueChange={(value) => {
            if (MobileNewThreadProject.literals.includes(value as MobileNewThreadProjectValue)) {
              updateSettings({ mobileNewThreadProject: value as MobileNewThreadProjectValue });
            }
          }}
        >
          <SelectTrigger size="sm" aria-label="New thread on mobile">
            <SelectValue>
              {(value: MobileNewThreadProjectValue | null) =>
                value === null ? "Mixed" : NEW_THREAD_LABELS[value]
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {MobileNewThreadProject.literals.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {NEW_THREAD_LABELS[mode]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function MobileWarmRecentChatsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="mobileWarmRecentChats"
      id="mobile-warm-recent-chats"
      description="After the thread list syncs, the mobile app loads the newest threads into its message cache, so they open without a wait."
      resetLabel="Reset warm recent chats on mobile to default"
    />
  );
}

export function MobileSidebarTabsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="mobileSidebarTabs"
      id="mobile-sidebar-tabs"
      description="The thread list of the mobile app shows the sidebar tabs. Tap a tab to show its threads, and hold it to change it."
      resetLabel="Reset sidebar tabs on mobile to default"
    />
  );
}
