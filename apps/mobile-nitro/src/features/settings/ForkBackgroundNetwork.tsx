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
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import { ToggleRow } from "./controls.tsx";
import { saveSettingsWrites } from "./settingsWrites.ts";
import { useScopedSettingsTargets } from "./useScopedSettingsTargets.ts";

const uniform = (values: ReadonlyArray<boolean>) =>
  values.every((each) => each === values[0]) ? (values[0] ?? null) : null;

/**
 * Fork: "Block background network contact" of the selected environments, with one switch per kind
 * under Advanced, like web and apps/mobile. This app itself makes no such contact.
 */
export function ForkBackgroundNetworkSection() {
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const { targets, projectSelected, access } = useScopedSettingsTargets();
  // An upstream server decodes these settings as defaults it does not follow.
  if (
    projectSelected ||
    targets.length === 0 ||
    targets.some(({ environment }) => !backgroundNetworkControlSettings(environment.serverConfig))
  ) {
    return null;
  }
  const policies = targets.map(({ environment }) => environment.serverConfig.managedPolicy);
  const locked = (path: string) => policies.some((policy) => isManagedSettingPath(policy, path));
  const readOnly = targets.some(({ environment }) => !access.canWrite(environment.environmentId));
  const write = async (patch: ServerSettingsPatch) => {
    // Each server applies one kind to its own record, so servers may differ elsewhere.
    const failure = await saveSettingsWrites(targets, (current) =>
      current.map(({ environment }) => ({ environmentId: environment.environmentId, patch })),
    );
    if (failure !== null) void showAlert(failure.title, failure.message);
  };
  return (
    <GroupedSection title={m(msg("Background network"))}>
      <ToggleRow
        icon="wifi.slash"
        title={m(msg("Block background network contact"))}
        description={m(
          msg(
            "Block every network contact that you did not start. Off keeps the recommended kinds: T3 Code and provider updates and kitshn on, T3 Connect and usage telemetry off.",
          ),
        )}
        value={uniform(targets.map(({ settings }) => blocksAllBackgroundNetwork(settings)))}
        disabled={
          readOnly || locked("blockBackgroundNetwork") || locked("backgroundNetworkOverrides")
        }
        onChange={(blockAll) => void write(backgroundNetworkMainSwitch(blockAll))}
      />
      <GroupedRow
        icon={expanded ? "chevron.down" : "chevron.right"}
        title={expanded ? m(msg("Hide advanced")) : m(msg("Advanced"))}
        subtitle={m(msg("One switch per kind of contact."))}
        onPress={() => setExpanded((value) => !value)}
      />
      {expanded
        ? BACKGROUND_NETWORK_CONTACT_ORDER.map((contact) => {
            const policy = policies.find(
              (candidate) => backgroundNetworkPolicyBlock(candidate, contact) !== undefined,
            );
            const value = uniform(
              targets.map(({ settings }, index) =>
                allowsBackgroundNetwork(settings, contact, policies[index]),
              ),
            );
            const description = m(BACKGROUND_NETWORK_CONTACT_DESCRIPTIONS[contact]);
            const status =
              value === null && policy === undefined
                ? null
                : backgroundNetworkKindStatus(
                    { contact, policyOrganization: policy?.organization, allowed: value ?? false },
                    m,
                  );
            return (
              <ToggleRow
                key={contact}
                title={m(BACKGROUND_NETWORK_CONTACT_LABELS[contact])}
                description={status === null ? description : `${description} ${status}`}
                value={value}
                disabled={
                  readOnly ||
                  policy !== undefined ||
                  locked(`backgroundNetworkOverrides.${contact}`)
                }
                onChange={(allowed) =>
                  void write({ setBackgroundNetworkKind: { contact, blocked: !allowed } })
                }
              />
            );
          })
        : null}
    </GroupedSection>
  );
}
