import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ToggleRow } from "../settings/controls.tsx";

/** Fork: Settings > General > Up next. The names are the ones of the desktop. */
export function ForkUpNextSettings() {
  const m = useMessages();
  const { upNextEnabled, upNextIgnoresRead, upNextPinnedFirst } = useAtomValue(preferencesAtom);
  return (
    <GroupedSection
      title={m(msg("Up next"))}
      footer={m(
        msg(
          "One list of the threads that want you, from all your machines. A line above the composer goes to the next one. Change its rules on web or desktop.",
        ),
      )}
    >
      <ToggleRow
        title={m(msg("Up next"))}
        value={upNextEnabled}
        onChange={(value) => void savePreferences({ upNextEnabled: value })}
      />
      {upNextEnabled ? (
        <ToggleRow
          title={m(msg("Threads wait until you decide"))}
          description={m(
            msg("A thread stays in the list until you reply, settle, snooze or archive it."),
          )}
          value={upNextIgnoresRead}
          onChange={(value) => void savePreferences({ upNextIgnoresRead: value })}
        />
      ) : null}
      {upNextEnabled ? (
        <ToggleRow
          title={m(msg("Pinned threads first"))}
          value={upNextPinnedFirst}
          onChange={(value) => void savePreferences({ upNextPinnedFirst: value })}
        />
      ) : null}
    </GroupedSection>
  );
}
