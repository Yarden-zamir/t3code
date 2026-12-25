import { rolloverSwitchValue } from "@t3tools/client-runtime/fork/accounts";
import { ACCOUNTS_COPY as COPY } from "@t3tools/client-runtime/fork/accountsCopy";
import { Link } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";

import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { SettingsRow } from "../settingsLayout";
import { useSettingsScope } from "../SettingsScopeContext";
import { useSearchableSetting } from "../settingsSearch";
import { useUpdateScopedSettings } from "../useScopedSettings";

/** Fork: whether threads change their account by themselves (`instanceRollover.enabled`). */
export function AccountsSwitchRow() {
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const enabled = rolloverSwitchValue(useSettingsScope().targets);
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("instance-rollover")}
      settingKeys={["instanceRollover"]}
      description={m(COPY.switchDescription)}
      control={
        <Switch
          mixed={enabled === null}
          checked={enabled ?? false}
          onCheckedChange={(checked) =>
            updateSettings({ instanceRollover: { enabled: Boolean(checked) } })
          }
          aria-label={m(COPY.switch)}
        />
      }
    />
  );
}

/** Fork: in Settings > Threads, where the switch was, a way to the page that has it now. */
export function AccountsLinkRow() {
  const m = useMessages();
  return (
    <SettingsRow
      title={m(COPY.switch)}
      description={
        <T>When an account is full, its threads can go on with another one of its group.</T>
      }
      control={
        <Button size="sm" variant="outline" render={<Link to="/settings/accounts" />}>
          {m(COPY.title)}
        </Button>
      }
    />
  );
}
