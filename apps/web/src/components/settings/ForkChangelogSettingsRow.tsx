import { type ClientSettings } from "@t3tools/contracts/settings";
import { useState } from "react";

import { useClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { ForkChangelogDialog } from "../forkChangelog/ForkChangelogDialog";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { ClientSettingReset } from "./ForkSwitchRow";

const selectForkChangelogEnabled = (settings: ClientSettings) => settings.forkChangelogEnabled;

/** Fork setting: turns on the changelog, and opens it from the About section. */
export function ForkChangelogSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const enabled = useClientSettings(selectForkChangelogEnabled);
  const [open, setOpen] = useState(false);

  return (
    <SettingsRow
      {...searchableSetting("fork-changelog")}
      description="Browse fork releases and their fork and upstream changes, see what upstream has that the fork does not, and the open pull request of the merge agent. Opens from here and from the update button."
      resetAction={
        <ClientSettingReset
          setting="forkChangelogEnabled"
          label="Reset fork changelog to default"
        />
      }
      control={
        <div className="flex items-center gap-2">
          {enabled ? (
            <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
              Open
            </Button>
          ) : null}
          <Switch
            checked={enabled}
            onCheckedChange={(checked) =>
              void updateClientSettings({ forkChangelogEnabled: Boolean(checked) })
            }
            aria-label="Fork changelog"
          />
          {enabled ? <ForkChangelogDialog open={open} onOpenChange={setOpen} /> : null}
        </div>
      }
    />
  );
}
