import {
  BACKGROUND_NETWORK_CONTACT_DESCRIPTIONS,
  BACKGROUND_NETWORK_CONTACT_LABELS,
  BACKGROUND_NETWORK_CONTACT_ORDER,
  backgroundNetworkControlSettings,
  backgroundNetworkKindStatus,
  pendingBackgroundNetworkOverrides,
} from "@t3tools/client-runtime/fork/backgroundNetwork";
import {
  allowsBackgroundNetwork,
  BackgroundNetworkContact,
  type BackgroundNetworkOverrides,
  backgroundNetworkMainSwitch,
  backgroundNetworkOverridesWith,
  backgroundNetworkPolicyBlock,
  blocksAllBackgroundNetwork,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import { SettingsActionRow } from "./components/SettingsActionRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import type { useForkMobileSettings } from "./forkMobileSettings";
import { uniformMobileSetting } from "./settings-scoped-server";

/**
 * Fork: "Block background network contact", a block-all switch with one on/off switch per kind
 * under Advanced, like web.
 * A single kind writes the whole override map, so it needs the same settings on every target.
 */
export function ForkMobileBackgroundNetworkSection(props: {
  readonly settings: ReturnType<typeof useForkMobileSettings>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [expanded, setExpanded] = useState(false);
  const [written, setWritten] = useState<BackgroundNetworkOverrides | null>(null);
  const { targets: savedTargets, disabled, write } = props.settings;
  // Each switch writes the whole record, so it builds on the last write until the settings show it.
  const targets = savedTargets.map((target) => {
    const overrides = pendingBackgroundNetworkOverrides(
      target.settings.backgroundNetworkOverrides,
      written,
    );
    return overrides === target.settings.backgroundNetworkOverrides
      ? target
      : { ...target, settings: { ...target.settings, backgroundNetworkOverrides: overrides } };
  });
  if (written !== null && targets.every((target, index) => target === savedTargets[index])) {
    setWritten(null);
  }
  const writeOverrides = (patch: {
    readonly blockBackgroundNetwork?: boolean;
    readonly backgroundNetworkOverrides: BackgroundNetworkOverrides;
  }) => {
    setWritten(patch.backgroundNetworkOverrides);
    write(patch, { onFailed: () => setWritten(null) });
  };
  // An upstream server decodes these settings as defaults it does not follow.
  if (
    savedTargets.some(
      (target) => backgroundNetworkControlSettings(target.environment.serverConfig) === null,
    )
  ) {
    return null;
  }
  const first = targets[0];
  const blockAllValues = targets.map((target) => blocksAllBackgroundNetwork(target.settings));
  const blockAll = blockAllValues.every((each) => each === blockAllValues[0])
    ? (blockAllValues[0] ?? null)
    : null;
  const sameKinds =
    uniformMobileSetting(targets, "blockBackgroundNetwork") !== null &&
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
        subtitle={gt`Block every network contact that you did not start. Off keeps the recommended kinds: T3 Code and provider updates and kitshn on, T3 Connect and usage telemetry off.`}
        value={blockAll}
        disabled={disabled}
        onValueChange={(value) => writeOverrides(backgroundNetworkMainSwitch(value))}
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
            const status = backgroundNetworkKindStatus(
              { contact, policyOrganization: policy?.organization, allowed: value ?? false },
              messages,
            );
            const description = messages(BACKGROUND_NETWORK_CONTACT_DESCRIPTIONS[contact]);
            return (
              <SettingsSwitchRow
                key={contact}
                label={messages(BACKGROUND_NETWORK_CONTACT_LABELS[contact])}
                subtitle={
                  contact === "connect"
                    ? gt`${{ description }} ${{ status }} The desktop app applies a change to sign-in after a restart.`
                    : gt`${{ description }} ${{ status }}`
                }
                value={value}
                disabled={disabled || !sameKinds || policy !== undefined}
                onValueChange={(nextAllowed) => {
                  if (first === undefined) return;
                  writeOverrides({
                    backgroundNetworkOverrides: backgroundNetworkOverridesWith(
                      first.settings,
                      contact,
                      !nextAllowed,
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
