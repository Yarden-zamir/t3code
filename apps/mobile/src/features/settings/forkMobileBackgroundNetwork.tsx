import {
  BACKGROUND_NETWORK_CONTACT_DESCRIPTIONS,
  BACKGROUND_NETWORK_CONTACT_LABELS,
  BACKGROUND_NETWORK_CONTACT_ORDER,
  backgroundNetworkControlSettings,
  backgroundNetworkKindStatus,
} from "@t3tools/client-runtime/fork/backgroundNetwork";
import {
  allowsBackgroundNetwork,
  backgroundNetworkMainSwitch,
  backgroundNetworkPolicyBlock,
  blocksAllBackgroundNetwork,
} from "@t3tools/contracts/forkSettings";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import { SettingsActionRow } from "./components/SettingsActionRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import type { useForkMobileSettings } from "./forkMobileSettings";

/**
 * Fork: "Block background network contact", a block-all switch with one on/off switch per kind
 * under Advanced, like web.
 */
export function ForkMobileBackgroundNetworkSection(props: {
  readonly settings: ReturnType<typeof useForkMobileSettings>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [expanded, setExpanded] = useState(false);
  const { targets, disabled, write } = props.settings;
  // An upstream server decodes these settings as defaults it does not follow.
  if (
    targets.some(
      (target) => backgroundNetworkControlSettings(target.environment.serverConfig) === null,
    )
  ) {
    return null;
  }
  // A managed lock makes the server refuse the write: one kind, the whole record or the main switch.
  const locked = (path: string) =>
    targets.some((target) =>
      isManagedSettingPath(target.environment.serverConfig.managedPolicy, path),
    );
  const mainSwitchLocked = locked("blockBackgroundNetwork") || locked("backgroundNetworkOverrides");
  const blockAllValues = targets.map((target) => blocksAllBackgroundNetwork(target.settings));
  const blockAll = blockAllValues.every((each) => each === blockAllValues[0])
    ? (blockAllValues[0] ?? null)
    : null;

  return (
    <SettingsSection title={gt`Background network`}>
      <SettingsSwitchRow
        icon="wifi.slash"
        label={gt`Block background network contact`}
        subtitle={gt`Block every network contact that you did not start. Off keeps the recommended kinds: T3 Code and provider updates and kitshn on, T3 Connect and usage telemetry off.`}
        value={blockAll}
        disabled={disabled || mainSwitchLocked}
        onValueChange={(value) => write(backgroundNetworkMainSwitch(value))}
      />
      <SettingsActionRow
        icon={expanded ? "chevron.down" : "chevron.right"}
        label={expanded ? gt`Hide advanced` : gt`Advanced`}
        description={gt`One switch per kind of contact.`}
        onPress={() => setExpanded((value) => !value)}
      />
      {expanded
        ? BACKGROUND_NETWORK_CONTACT_ORDER.map((contact) => {
            const policy = targets
              .map((target) => target.environment.serverConfig.managedPolicy)
              .find((candidate) => backgroundNetworkPolicyBlock(candidate, contact) !== undefined);
            const allowed = targets.map((target) =>
              allowsBackgroundNetwork(
                target.settings,
                contact,
                target.environment.serverConfig.managedPolicy,
              ),
            );
            const value = allowed.every((each) => each === allowed[0])
              ? (allowed[0] ?? null)
              : null;
            // Servers that disagree have no one state to name; the switch shows them as mixed.
            const status =
              value === null && policy === undefined
                ? null
                : backgroundNetworkKindStatus(
                    { contact, policyOrganization: policy?.organization, allowed: value ?? false },
                    messages,
                  );
            const description = messages(BACKGROUND_NETWORK_CONTACT_DESCRIPTIONS[contact]);
            return (
              <SettingsSwitchRow
                key={contact}
                label={messages(BACKGROUND_NETWORK_CONTACT_LABELS[contact])}
                subtitle={
                  status === null
                    ? description
                    : contact === "connect"
                      ? gt`${{ description }} ${{ status }} The desktop app applies a change to sign-in after a restart.`
                      : gt`${{ description }} ${{ status }}`
                }
                value={value}
                disabled={
                  disabled ||
                  locked(`backgroundNetworkOverrides.${contact}`) ||
                  policy !== undefined
                }
                // Each server sets this kind on its own record, so servers may differ elsewhere.
                onValueChange={(nextAllowed) =>
                  write({ setBackgroundNetworkKind: { contact, blocked: !nextAllowed } })
                }
              />
            );
          })
        : null}
    </SettingsSection>
  );
}
