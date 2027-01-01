import { type ClientSettings } from "@t3tools/contracts/settings";
import {
  MAX_IN_APP_NOTIFICATION_SECONDS,
  MIN_IN_APP_NOTIFICATION_SECONDS,
} from "@t3tools/contracts/forkSettings";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { BoundedIntegerInput } from "./BoundedIntegerInput";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { ClientSettingReset, ClientSwitchRow } from "./ForkSwitchRow";

const selectSeconds = (settings: ClientSettings) => settings.inAppNotificationSeconds;

/** Fork: how long in-app thread notifications show, which ones show, and when they close. */
export function InAppNotificationSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const seconds = useClientSettings(selectSeconds);
  return (
    <>
      <SettingsRow
        {...searchableSetting("in-app-notification-seconds")}
        description="Seconds that an in-app notification shows. The time stops while the pointer is on it."
        resetAction={
          <ClientSettingReset
            setting="inAppNotificationSeconds"
            label="Reset in-app notification time to default"
          />
        }
        control={
          <BoundedIntegerInput
            value={seconds}
            min={MIN_IN_APP_NOTIFICATION_SECONDS}
            max={MAX_IN_APP_NOTIFICATION_SECONDS}
            onCommit={(value) => void updateClientSettings({ inAppNotificationSeconds: value })}
            aria-label="In-app notification time"
          />
        }
      />
      <ClientSwitchRow
        setting="inAppNotificationCompletions"
        id="in-app-notification-completions"
        resetLabel="Reset notify when a thread finishes to default"
        description="Show an in-app notification when a thread or terminal program finishes. Off shows only threads that need input or approval, or that failed."
      />
      <ClientSwitchRow
        setting="inAppNotificationAttentionStays"
        id="in-app-notification-attention-stays"
        resetLabel="Reset keep notifications that need you to default"
        description="Notifications for input, approval or a failure stay until you close them."
      />
      <ClientSwitchRow
        setting="inAppNotificationClosesOnOpen"
        id="in-app-notification-closes-on-open"
        resetLabel="Reset close notifications of an opened thread to default"
        description="When you open a thread in any way, its in-app notifications close."
      />
    </>
  );
}
