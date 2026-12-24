/**
 * Fork: the app token of this phone in the Fork settings page. "Refresh machines" reads the
 * machine list from the portal now (MM-914), so a machine that gained access pairs at once.
 */
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { requestAppTokenSync } from "../../connection/forkAppTokenRepair";
import { mobilePreferencesAtom } from "../../state/preferences";
import { SettingsSection } from "./components/SettingsSection";

export function useAppTokenClient() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) ? preferences.value.appTokenClient : undefined;
}

export function AppTokenSettingsSection() {
  const gt = useGT();
  const client = useAppTokenClient();
  // "Refresh machines" reads the device machine list of kitshn, which needs kitshn 3 support.
  if (client === undefined) return null;
  return (
    <SettingsSection
      title={gt`App token`}
      footer={gt`This phone checks kitshn when the app opens. If a machine ends its session, the phone pairs again automatically.`}
    >
      <ListActionRow
        icon="arrow.uturn.backward"
        label={gt`Refresh machines`}
        detail={new URL(client.machinesUrl).host}
        onPress={requestAppTokenSync}
      />
    </SettingsSection>
  );
}
