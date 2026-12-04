import { part, plural, useGT } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Linking } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Effect from "effect/Effect";
import { settleAsyncResult } from "@t3tools/client-runtime/state/runtime";

import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { runtime } from "../../lib/runtime";
import {
  disableForkNativePush,
  enableForkNativePush,
  forkNativePushEnabled,
  subscribeForkNativePush,
  testForkNativePush,
} from "../agent-awareness/forkNativePush";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/**
 * Fork: the Notifications page of the fork APK. Each connected server pushes to this phone
 * through FCM (`forkNativePush.ts`), so it needs no T3 Connect sign-in.
 */
export function ForkNativePushSettingsScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const enabled = useSyncExternalStore(subscribeForkNativePush, forkNativePushEnabled);
  const [busy, setBusy] = useState(false);

  const turnOn = async () => {
    const permission = await settleAsyncResult(() =>
      runtime.runPromiseExit(
        requestAgentNotificationPermission.pipe(Effect.orElseSucceed(() => null)),
      ),
    );
    if (permission._tag !== "Success" || permission.value?.type !== "granted") {
      Dialog.alert(
        gt`Notifications disabled`,
        gt`Notifications were denied for this app. Open Settings to enable them.`,
        [
          { text: gt`Cancel`, style: "cancel" },
          { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
        ],
      );
      return;
    }
    const accepted = await enableForkNativePush();
    if (accepted === null) {
      Dialog.alert(
        gt`Notifications unavailable`,
        gt`This app build has no push service. Install a newer build.`,
      );
    } else if (accepted === 0) {
      Dialog.alert(
        gt`Couldn't finish enabling notifications`,
        gt`No connected environment accepted this device. Notifications start when an environment connects.`,
      );
    }
  };

  const onValueChange = async (next: boolean) => {
    setBusy(true);
    await (next ? turnOn() : disableForkNativePush());
    setBusy(false);
  };

  const sendTest = async () => {
    setBusy(true);
    const outcome = await testForkNativePush();
    setBusy(false);
    if (outcome.type === "delivered") {
      Dialog.alert(
        gt`Test sent`,
        gt`Sent a test notification from ${plural(
          { count: outcome.count },
          {
            one: part`${{ count: outcome.count }} environment`,
            other: part`${{ count: outcome.count }} environments`,
          },
        )}.`,
      );
      return;
    }
    Dialog.alert(
      gt`Test failed`,
      outcome.details.length > 0
        ? gt`The environments answered: ${{ answers: outcome.details.join(", ") }}. An environment needs its FCM key (t3 native-push set-key) for no-key.`
        : gt`No connected environment. Connect an environment and try again.`,
    );
  };

  return (
    <SettingsScreen title={gt`Notifications`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title={gt`Agent activity`}>
          <SettingsSwitchRow
            icon="bell.badge"
            label={gt`Device Notifications`}
            subtitle={gt`Each connected environment notifies this phone when a thread needs you, completes or fails.`}
            disabled={busy}
            value={enabled}
            onValueChange={(next) => void onValueChange(next)}
          />
          {enabled ? (
            <SettingsRow
              icon="bell.badge"
              label={gt`Send a test notification`}
              disabled={busy}
              onPress={() => void sendTest()}
            />
          ) : null}
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
