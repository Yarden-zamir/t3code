import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const SETTING_KEYS = ["kitshnMcpOAuthAddress"] as const;

export function KitshnMcpOAuthAddressSettingsRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed([...SETTING_KEYS]);
  return (
    <SettingsRow
      {...searchableSetting("kitshn-mcp-oauth-address")}
      serverScoped
      settingKeys={[...SETTING_KEYS]}
      description={gt`kitshn also exposes this machine on a second hostname that ends in -mcp, for MCP clients that sign in with OAuth. Set up the Cloudflare Access bypass for its MCP paths yourself.`}
      resetAction={
        mixed ||
        settings.kitshnMcpOAuthAddress !== DEFAULT_SERVER_SETTINGS.kitshnMcpOAuthAddress ? (
          <SettingResetButton
            ariaLabel={gt`Reset MCP OAuth address to default`}
            onClick={() =>
              updateSettings({
                kitshnMcpOAuthAddress: DEFAULT_SERVER_SETTINGS.kitshnMcpOAuthAddress,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={[...SETTING_KEYS]}
          checked={settings.kitshnMcpOAuthAddress}
          onCheckedChange={(checked) => updateSettings({ kitshnMcpOAuthAddress: Boolean(checked) })}
          aria-label={gt`Expose an MCP OAuth address`}
        />
      }
    />
  );
}
