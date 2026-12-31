import { backgroundNetworkControlSettings } from "@t3tools/client-runtime/fork/backgroundNetwork";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import { ToggleRow } from "./controls.tsx";
import { saveSettingsWrites } from "./settingsWrites.ts";
import { useScopedSettingsTargets } from "./useScopedSettingsTargets.ts";

const FEATURES = [
  {
    key: "terminalThreads",
    icon: "terminal",
    title: msg("Terminal threads"),
    description: msg("A new thread offers Terminal: a thread whose screen is a live shell."),
  },
  {
    key: "threadAddressing",
    icon: "link",
    title: msg("Thread addressing"),
    description: msg(
      "Web addresses of threads show as thread links in chat, and each message has a button that copies a link to it.",
    ),
  },
] as const;

/** Fork: the switches of terminal threads and thread addressing, for the selected environments. */
export function ForkThreadFeaturesSection() {
  const m = useMessages();
  const { targets, projectSelected, access } = useScopedSettingsTargets();
  // An upstream server decodes these settings as defaults it does not follow.
  const shown = targets.filter(
    ({ environment }) => backgroundNetworkControlSettings(environment.serverConfig) !== null,
  );
  if (projectSelected || shown.length === 0) return null;
  return (
    <GroupedSection>
      {FEATURES.map(({ key, icon, title, description }) => {
        const first = shown[0]!.settings[key];
        return (
          <ToggleRow
            key={key}
            icon={icon}
            title={m(title)}
            description={m(description)}
            value={shown.every(({ settings }) => settings[key] === first) ? first : null}
            disabled={shown.some(
              ({ environment }) =>
                !access.canWrite(environment.environmentId) ||
                isManagedSettingPath(environment.serverConfig.managedPolicy, key),
            )}
            onChange={(value) =>
              void saveSettingsWrites(shown, (current) =>
                current.map(({ environment }) => ({
                  environmentId: environment.environmentId,
                  patch: { [key]: value },
                })),
              ).then((failure) => {
                if (failure !== null) void showAlert(failure.title, failure.message);
              })
            }
          />
        );
      })}
    </GroupedSection>
  );
}
