import {
  BACKGROUND_NETWORK_CONTACT_LABELS,
  backgroundNetworkKindStatus,
} from "@t3tools/client-runtime/fork/backgroundNetwork";
import {
  allowsBackgroundNetwork,
  BackgroundNetworkContact,
  backgroundNetworkOverridesWith,
  backgroundNetworkPolicyBlock,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import { SettingsActionRow } from "./components/SettingsActionRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import type { useForkMobileSettings } from "./forkMobileSettings";
import { uniformMobileSetting } from "./settings-scoped-server";

/**
 * Fork: "Block background network contact" with one switch per kind under Advanced, like web.
 * A single kind writes the whole override map, so it needs the same settings on every target.
 */
export function ForkMobileBackgroundNetworkSection(props: {
  readonly settings: ReturnType<typeof useForkMobileSettings>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [expanded, setExpanded] = useState(false);
  const { targets, disabled, write } = props.settings;
  const first = targets[0];
  const blockAll = uniformMobileSetting(targets, "blockBackgroundNetwork");
  const sameKinds =
    blockAll !== null &&
    first !== undefined &&
    BackgroundNetworkContact.literals.every((contact) =>
      targets.every(
        (target) =>
          target.settings.backgroundNetworkOverrides[contact] ===
          first.settings.backgroundNetworkOverrides[contact],
      ),
    );

  return (
    <SettingsSection title={gt`Background network`}>
      <SettingsSwitchRow
        icon="wifi.slash"
        label={gt`Block background network contact`}
        subtitle={gt`The server makes no network contact that you did not start: no telemetry, automatic update checks, T3 Connect or kitshn registration at start.`}
        value={blockAll}
        disabled={disabled}
        onValueChange={(value) =>
          write({ blockBackgroundNetwork: value, backgroundNetworkOverrides: {} })
        }
      />
      <SettingsActionRow
        icon={expanded ? "chevron.down" : "chevron.right"}
        label={expanded ? gt`Hide advanced` : gt`Advanced`}
        description={gt`One switch per kind of contact.`}
        onPress={() => setExpanded((value) => !value)}
      />
      {expanded
        ? BackgroundNetworkContact.literals.map((contact) => {
            const policy = targets
              .map((target) => target.environment.serverConfig.managedPolicy)
              .find((candidate) => backgroundNetworkPolicyBlock(candidate, contact) !== undefined);
            const blocked = targets.map(
              (target) =>
                !allowsBackgroundNetwork(
                  target.settings,
                  contact,
                  target.environment.serverConfig.managedPolicy,
                ),
            );
            const value = blocked.every((each) => each === blocked[0])
              ? (blocked[0] ?? null)
              : null;
            const status = backgroundNetworkKindStatus(
              {
                policyOrganization: policy?.organization,
                blocked: value ?? true,
                differs: first?.settings.backgroundNetworkOverrides[contact] !== undefined,
              },
              messages,
            );
            return (
              <SettingsSwitchRow
                key={contact}
                label={messages(BACKGROUND_NETWORK_CONTACT_LABELS[contact])}
                subtitle={
                  contact === "connect"
                    ? gt`${{ status }} The desktop app applies a change to sign-in after a restart.`
                    : status
                }
                value={value}
                disabled={disabled || !sameKinds || policy !== undefined}
                onValueChange={(nextBlocked) => {
                  if (first === undefined) return;
                  write({
                    backgroundNetworkOverrides: backgroundNetworkOverridesWith(
                      first.settings,
                      contact,
                      nextBlocked,
                    ),
                  });
                }}
              />
            );
          })
        : null}
    </SettingsSection>
  );
}
