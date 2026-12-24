import { isElectron } from "../../env";
import { DeviceInviteSettingsRow } from "../../machineMap/desktopDevice";
import { useMachineMapState } from "../../state/machineMap";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { ForkSettingsSlot } from "./ForkSettingsSlot";
import { BackgroundNetworkBlockedNotice } from "./BackgroundNetworkSettings";
import type { MachineMapClientState } from "@t3tools/contracts/machineMapClient";

import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

/** Fork: Settings > Machines: kitshn and the machine settings of the selected environment. */
export function MachinesSettingsPanel() {
  const { environment } = useSettingsScope();
  const { state } = useMachineMapState(environment?.environmentId ?? null);
  if (environment === null) return null;
  const cardError = state?.connection.cardError ?? null;
  return (
    <SettingsPageContainer>
      {cardError === null ? null : (
        <Alert variant="warning">
          <AlertTitle>kitshn has no T3 card for this machine</AlertTitle>
          <AlertDescription>{cardError}</AlertDescription>
        </Alert>
      )}
      <SettingsSection title="kitshn">
        {state === null ? null : <ConnectionRow connection={state.connection} />}
        {isElectron ? <DeviceInviteSettingsRow /> : null}
        <ForkSettingsSlot place="machines-machine-map" />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const STATUS_TITLE = {
  off: "Not with kitshn",
  connecting: "Connecting to kitshn",
  registered: "Connected to kitshn",
} as const;

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** K-1611: the provider connection of this server and what kitshn gave it. */
function ConnectionRow({ connection }: { connection: MachineMapClientState["connection"] }) {
  // While off, this server does not talk to kitshn, so the contact facts say nothing.
  const facts =
    connection.status === "off"
      ? []
      : [
          `${connection.reachedMachines} reached machines`,
          connection.linkProxy ? "link proxy ready" : "no link proxy",
        ];
  const title = STATUS_TITLE[connection.status];
  const description = [
    connection.detail === null ? null : sentence(connection.detail),
    facts.length > 0 ? sentence(facts.join(" · ")) : null,
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <SettingsRow
      title={title}
      description={description}
      status={
        connection.status === "off" ? <BackgroundNetworkBlockedNotice contact="kitshn" /> : null
      }
      copyActions={[
        { label: "Copy status", value: [title, description].filter(Boolean).join(". ") },
      ]}
    />
  );
}
