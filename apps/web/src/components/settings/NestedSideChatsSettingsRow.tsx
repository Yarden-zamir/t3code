import { useGT } from "gt-react";

import { ScopedSwitch } from "./ScopedSwitch";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/**
 * Fork: `nestedSideChatsEnabled`, side chats started from inside side chats. Shows only when every
 * machine in scope has the setting, since older and upstream servers ignore it.
 */
export function NestedSideChatsSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const connectedEnvironments = useOptionalSettingsScope()?.connectedEnvironments ?? [];
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  if (
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (environment) => environment.serverConfig?.environment.capabilities.nestedSideChats !== true,
    )
  )
    return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("nested-side-chats")}
      settingKeys={["nestedSideChatsEnabled"]}
      description={gt`Start a side chat from inside another side chat, at any depth. It opens as a tab next to the one it came from.`}
      control={
        <ScopedSwitch
          settingKeys={["nestedSideChatsEnabled"]}
          checked={settings.nestedSideChatsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ nestedSideChatsEnabled: Boolean(checked) })
          }
          aria-label={gt`Side chats in side chats`}
        />
      }
    />
  );
}
