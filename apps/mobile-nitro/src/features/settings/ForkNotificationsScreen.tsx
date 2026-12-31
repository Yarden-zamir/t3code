import { msg, part, plural } from "gt-i18n";
import { useEffect, useState, useSyncExternalStore } from "react";

import { T3_CONNECT } from "../../cloud/forkConnect.ts";
import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import { nativePush, supportsNativePush } from "../notifications/forkNativePush.ts";
import { ActionRow, Note, SettingsPage, ToggleRow } from "./controls.tsx";
import { NotificationsScreen } from "./NotificationsScreen.tsx";

async function isBlocked(): Promise<boolean> {
  return (await t3Platform().getNotificationPermission()) !== "granted";
}

async function explainDenied(): Promise<void> {
  const choice = await showAlert(
    mNow(msg("Notifications disabled")),
    mNow(msg("Notifications were denied for this app. Open Settings to enable them.")),
    [{ title: mNow(msg("Cancel")), style: "cancel" }, { title: mNow(msg("Open Settings")) }],
  );
  if (choice === 1) t3Platform().openAppSettings();
}

async function turnOn(): Promise<void> {
  if ((await t3Platform().requestNotificationPermission()) !== "granted") return explainDenied();
  let accepted: number | null;
  try {
    accepted = await nativePush.enable();
  } catch (cause) {
    const noFirebase = String(cause).includes("google-services.json");
    void showAlert(
      mNow(msg("Notifications unavailable")),
      noFirebase
        ? mNow(msg("This app build has no push service. Install a newer build."))
        : mNow(msg("Google's push service did not answer. Check your connection and try again.")),
    );
    return;
  }
  if (accepted !== 0) return;
  void showAlert(
    mNow(msg("Couldn't finish enabling notifications")),
    mNow(
      msg(
        "No connected environment accepted this device. Notifications start when an environment connects.",
      ),
    ),
  );
}

async function sendTest(): Promise<void> {
  const outcome = await nativePush.test();
  if (outcome.type === "delivered") {
    const { count } = outcome;
    void showAlert(
      mNow(msg("Test sent")),
      mNow(
        msg`Sent a test notification from ${plural({ count }, { one: part`${{ count }} environment`, other: part`${{ count }} environments` })}.`,
      ),
    );
    return;
  }
  void showAlert(
    mNow(msg("Test failed")),
    outcome.answers.length > 0
      ? mNow(
          msg`The environments answered: ${{ answers: outcome.answers.join(", ") }}. An environment needs its FCM key (t3 native-push set-key) for no-key.`,
        )
      : mNow(msg("No connected environment. Connect an environment and try again.")),
  );
}

/** Fork: Settings → Notifications. Each connected server pushes to this phone itself. */
function NativePushScreen() {
  const m = useMessages();
  const enabled = useSyncExternalStore(nativePush.subscribe, nativePush.enabled);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    const read = () => void isBlocked().then(setBlocked);
    read();
    return onAppStateChange((state) => {
      if (state === "active") read();
    });
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
      setBlocked(await isBlocked());
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Agent activity"))}>
        <ToggleRow
          title={m(msg("Device Notifications"))}
          description={m(
            msg(
              "Each connected environment notifies this phone when a thread needs you, completes or fails.",
            ),
          )}
          value={enabled}
          // Turning off never waits for a server.
          disabled={busy && !enabled}
          onChange={(next) => (next ? void run(turnOn) : nativePush.disable())}
        />
        {enabled ? (
          <ActionRow
            icon="bell.badge"
            title={m(msg("Send a test notification"))}
            disabled={busy || blocked}
            onPress={() => void run(sendTest)}
          />
        ) : null}
        {enabled && blocked ? (
          <ActionRow
            icon="gearshape"
            title={m(msg("Open Settings"))}
            onPress={() => t3Platform().openAppSettings()}
          />
        ) : null}
      </GroupedSection>
      {enabled && blocked ? (
        <Note tone="danger">
          {m(msg("Notifications were denied for this app. Open Settings to enable them."))}
        </Note>
      ) : null}
    </SettingsPage>
  );
}

export function ForkNotificationsScreen() {
  return !T3_CONNECT && supportsNativePush ? <NativePushScreen /> : <NotificationsScreen />;
}
