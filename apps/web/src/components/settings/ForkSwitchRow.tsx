import {
  type ClientSettings,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  type ServerSettings,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import type { ReactNode } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { type SettingsSearchItemId, useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

type SwitchKey<Settings> = {
  [Key in keyof Settings]-?: Settings[Key] extends boolean ? Key : never;
}[keyof Settings];

interface SwitchRowProps<Key> {
  readonly setting: Key;
  readonly id: SettingsSearchItemId;
  readonly description: ReactNode;
  readonly status?: ReactNode;
  readonly resetLabel: string;
  /** The name of the switch, when it is not the title of the row. */
  readonly label?: string;
}

const serverKeys = (setting: keyof UnifiedSettings) =>
  setting in DEFAULT_SERVER_SETTINGS ? [setting as keyof ServerSettings] : [];

/** Fork: the reset button of a simple setting, while it is not at its default. */
export function ClientSettingReset(props: {
  readonly setting: keyof ClientSettings;
  readonly label: string;
}) {
  const { setting } = props;
  const fallback = DEFAULT_CLIENT_SETTINGS[setting];
  if (useClientSettings((settings) => settings[setting]) === fallback) return null;
  return (
    <SettingResetButton
      ariaLabel={props.label}
      onClick={() => void updateClientSettings({ [setting]: fallback })}
    />
  );
}

/** Fork: `ClientSettingReset` for the selected settings scope. */
export function ScopedSettingReset(props: {
  readonly setting: keyof UnifiedSettings;
  readonly label: string;
}) {
  const { setting } = props;
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(serverKeys(setting));
  const fallback = DEFAULT_UNIFIED_SETTINGS[setting];
  if (!mixed && settings[setting] === fallback) return null;
  return (
    <SettingResetButton
      ariaLabel={props.label}
      onClick={() => updateSettings({ [setting]: fallback })}
    />
  );
}

/** Fork: the row of an on/off setting of this client. */
export function ClientSwitchRow(props: SwitchRowProps<SwitchKey<ClientSettings>>) {
  const { setting } = props;
  const row = useSearchableSetting()(props.id);
  const checked = useClientSettings((settings) => settings[setting]);
  return (
    <SettingsRow
      {...row}
      description={props.description}
      status={props.status}
      resetAction={<ClientSettingReset setting={setting} label={props.resetLabel} />}
      control={
        <Switch
          checked={checked}
          onCheckedChange={(next) => void updateClientSettings({ [setting]: next })}
          aria-label={props.label ?? row.title}
        />
      }
    />
  );
}

/**
 * Fork: the row of an on/off setting that saves through the selected settings scope. With all
 * environments selected, kitshn shares the change, also of a client setting.
 */
export function ScopedSwitchRow(props: SwitchRowProps<SwitchKey<UnifiedSettings>>) {
  const { setting } = props;
  const row = useSearchableSetting()(props.id);
  const checked = useScopedSettings((settings) => settings[setting]);
  const updateSettings = useUpdateScopedSettings();
  const settingKeys = serverKeys(setting);
  return (
    <SettingsRow
      {...row}
      serverScoped={settingKeys.length > 0}
      settingKeys={settingKeys}
      description={props.description}
      status={props.status}
      resetAction={<ScopedSettingReset setting={setting} label={props.resetLabel} />}
      control={
        <ScopedSwitch
          settingKeys={settingKeys}
          checked={checked}
          onCheckedChange={(next) => updateSettings({ [setting]: next })}
          aria-label={props.label ?? row.title}
        />
      }
    />
  );
}
