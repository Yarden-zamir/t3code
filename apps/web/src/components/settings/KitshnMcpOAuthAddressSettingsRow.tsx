import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { useMachineMapState } from "../../state/machineMap";
import { Button } from "../ui/button";
import { useSettingsScope } from "./SettingsScopeContext";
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
  const { environment } = useSettingsScope();
  const { state } = useMachineMapState(environment?.environmentId ?? null);
  const origin = state?.connection.mcpOrigin;
  const url = origin && URL.parse(origin);
  const endpoint =
    settings.kitshnMcpOAuthAddress && url && url.protocol === "https:" && url.origin === origin
      ? url.origin + "/mcp"
      : null;
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed([...SETTING_KEYS]);
  return (
    <SettingsRow
      {...searchableSetting("kitshn-mcp-oauth-address")}
      serverScoped
      settingKeys={[...SETTING_KEYS]}
      description={
        endpoint ??
        gt`Give MCP apps an OAuth address. Choose machines, access and duration in Kitshn.`
      }
      copyActions={endpoint ? [{ label: gt`Copy MCP URL`, value: endpoint }] : []}
      status={
        endpoint ? (
          <Button
            size="xs"
            variant="outline"
            render={
              <a
                href={new URL("/oauth/mcp/apps", endpoint).href}
                target="_blank"
                rel="noreferrer"
              />
            }
          >{gt`Set up or manage apps`}</Button>
        ) : null
      }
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
