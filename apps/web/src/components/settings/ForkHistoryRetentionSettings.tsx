import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_TOOL_OUTPUT_CLEAR_AFTER_DAYS,
  DEFAULT_TOOL_OUTPUT_TRUNCATE_AFTER_DAYS,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import { supportsToolOutputRetention, type ToolOutputRetentionKey } from "./forkHistoryRetention";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { RetentionControl } from "./StorageSettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/**
 * Fork: history retention on the Maintenance page. Ages count from the end of each turn, and
 * the database file shrinks only once the freed space is compacted.
 */
export function HistoryRetentionSettingsRows() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const truncateDays = settings.toolOutputTruncateAfterDays;
  const clearDays = settings.toolOutputClearAfterDays;
  const usageDays =
    settings.usageHistoryRetentionDays === "unlimited" ? null : settings.usageHistoryRetentionDays;
  const reset = (key: ToolOutputRetentionKey | "usageHistoryRetentionDays", label: string) =>
    settings[key] === DEFAULT_SERVER_SETTINGS[key] ? null : (
      <SettingResetButton
        ariaLabel={label}
        onClick={() => updateSettings({ [key]: DEFAULT_SERVER_SETTINGS[key] })}
      />
    );
  return (
    <>
      {supportsToolOutputRetention(connectedEnvironments) && (
        <>
          <SettingsRow
            {...searchableSetting("tool-output-retention")}
            serverScoped
            settingKeys={["toolOutputTruncateAfterDays"]}
            description={gt`Keep a short preview of command and tool output once its turn finished this many days ago. Inline images are removed. Messages and running work are never changed.`}
            resetAction={reset(
              "toolOutputTruncateAfterDays",
              gt`Reset shorten old tool output to default`,
            )}
            control={
              <RetentionControl
                label={gt`Shorten old tool output`}
                value={truncateDays}
                enableDays={DEFAULT_TOOL_OUTPUT_TRUNCATE_AFTER_DAYS}
                onChange={(toolOutputTruncateAfterDays, onFailed) =>
                  updateSettings({ toolOutputTruncateAfterDays }, { onFailed })
                }
              />
            }
          />
          <SettingsRow
            {...searchableSetting("tool-output-clear")}
            serverScoped
            settingKeys={["toolOutputClearAfterDays"]}
            status={
              truncateDays !== null && clearDays !== null && clearDays <= truncateDays
                ? gt`Clears output before it would be shortened.`
                : undefined
            }
            description={gt`Replace command and tool output with a short note once its turn finished this many days ago. Short output is kept.`}
            resetAction={reset(
              "toolOutputClearAfterDays",
              gt`Reset clear old tool output to default`,
            )}
            control={
              <RetentionControl
                label={gt`Clear old tool output`}
                value={clearDays}
                enableDays={DEFAULT_TOOL_OUTPUT_CLEAR_AFTER_DAYS}
                onChange={(toolOutputClearAfterDays, onFailed) =>
                  updateSettings({ toolOutputClearAfterDays }, { onFailed })
                }
              />
            }
          />
        </>
      )}
      <SettingsRow
        {...searchableSetting("usage-history-retention")}
        serverScoped
        settingKeys={["usageHistoryRetentionDays"]}
        description={gt`Delete usage records older than this many days. Off keeps all usage history.`}
        resetAction={reset("usageHistoryRetentionDays", gt`Reset keep usage history to default`)}
        control={
          <RetentionControl
            label={gt`Keep usage history`}
            value={usageDays}
            enableDays={92}
            onChange={(days, onFailed) =>
              updateSettings({ usageHistoryRetentionDays: days ?? "unlimited" }, { onFailed })
            }
          />
        }
      />
    </>
  );
}
