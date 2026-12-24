import {
  allowsBackgroundNetwork,
  type BackgroundNetworkContact,
  backgroundNetworkMainSwitch,
  backgroundNetworkPolicyBlock,
  type BackgroundNetworkOverrides,
  blocksAllBackgroundNetwork,
} from "@t3tools/contracts/forkSettings";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { Link } from "@tanstack/react-router";
import {
  backgroundNetworkControlSettings,
  BACKGROUND_NETWORK_CONTACT_DESCRIPTIONS,
  BACKGROUND_NETWORK_CONTACT_LABELS,
  BACKGROUND_NETWORK_CONTACT_ORDER,
  backgroundNetworkKindStatus,
} from "@t3tools/client-runtime/fork/backgroundNetwork";
import { T, useGT, useMessages } from "gt-react";
import * as Equal from "effect/Equal";

import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { AdvancedSettings } from "./AdvancedSettings";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow, useSettingsTargetPolicies } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const SETTING_KEYS = ["blockBackgroundNetwork", "backgroundNetworkOverrides"] as const;
const SEARCH_ID = "block-background-network";

interface BackgroundNetworkSettings {
  readonly blockBackgroundNetwork: boolean;
  readonly backgroundNetworkOverrides: BackgroundNetworkOverrides;
}

/** Whether every settings target follows the setting; an upstream server only decodes its defaults. */
function useBackgroundNetworkControl() {
  const { connectedEnvironments } = useSettingsScope();
  return (
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (target) => backgroundNetworkControlSettings(target.serverConfig) !== null,
    )
  );
}

/** The first policy of the settings targets that locks `contact` (or every kind) against changes. */
function useLockingPolicy() {
  const policies = useSettingsTargetPolicies();
  return (contact: BackgroundNetworkContact) =>
    policies.find((policy) =>
      isManagedSettingPath(policy, `backgroundNetworkOverrides.${contact}`),
    );
}

/** The first policy of the settings targets that blocks `contact`, so it wins over the setting. */
function useBlockingPolicy() {
  const policies = useSettingsTargetPolicies();
  return (contact: BackgroundNetworkContact) =>
    policies.find((policy) => backgroundNetworkPolicyBlock(policy, contact) !== undefined);
}

/**
 * Fork: one on/off switch per kind of background contact, for Settings and the Welcome page. A
 * kind that a managed policy blocks is off and locked.
 */
export function BackgroundNetworkContactRows({
  settings,
  blockingOrganization,
  lockedKind,
  mixedKind,
  disabled,
  onChange,
}: {
  readonly settings: BackgroundNetworkSettings;
  readonly blockingOrganization: (contact: BackgroundNetworkContact) => string | undefined;
  /** Whether a managed setting lock holds this kind, so the server refuses a change. */
  readonly lockedKind: (contact: BackgroundNetworkContact) => boolean;
  /** Whether the selected servers disagree on this kind; a switch then sets it on each of them. */
  readonly mixedKind?: ((contact: BackgroundNetworkContact) => boolean) | undefined;
  readonly disabled: boolean;
  readonly onChange: (contact: BackgroundNetworkContact, blocked: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return BACKGROUND_NETWORK_CONTACT_ORDER.map((contact) => {
    const organization = blockingOrganization(contact);
    const allowed =
      organization === undefined && allowsBackgroundNetwork(settings, contact, undefined);
    // Servers that disagree have no one state to name, as on mobile.
    const mixed = organization === undefined && (mixedKind?.(contact) ?? false);
    const label = m(BACKGROUND_NETWORK_CONTACT_LABELS[contact]);
    return (
      <label
        key={contact}
        className="flex min-h-10 items-center justify-between gap-4 px-3 py-2 text-xs sm:px-4"
      >
        <span className="min-w-0">
          <span className="text-foreground">{label}</span>
          <span className="block text-muted-foreground">
            {m(BACKGROUND_NETWORK_CONTACT_DESCRIPTIONS[contact])}
          </span>
          {mixed ? null : (
            <span className="block text-muted-foreground">
              {backgroundNetworkKindStatus(
                { contact, policyOrganization: organization, allowed },
                m,
              )}
            </span>
          )}
          {contact === "connect" ? (
            <span className="block text-muted-foreground">
              <T>The desktop app applies a change to sign-in after a restart.</T>
            </span>
          ) : null}
        </span>
        <Switch
          mixed={mixed}
          checked={mixed ? false : allowed}
          disabled={disabled || organization !== undefined || lockedKind(contact)}
          onCheckedChange={(checked) => onChange(contact, !checked)}
          aria-label={gt`Allow ${{ label }}`}
        />
      </label>
    );
  });
}

/** Fork: "Block background network contact", a block-all switch with one switch per kind under Advanced. */
export function BackgroundNetworkSettingsRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const blockingPolicy = useBlockingPolicy();
  const mixed = useScopedSettingsMixed([...SETTING_KEYS]);
  const lockingPolicy = useLockingPolicy();
  const { targets } = useSettingsScope();
  // Each server sets a kind on its own record, so a mixed switch still sets it on every server.
  const kindMixed = (contact: BackgroundNetworkContact) =>
    new Set(targets.map((target) => allowsBackgroundNetwork(target.settings, contact, undefined)))
      .size > 1;
  const controlled = useBackgroundNetworkControl();
  if (!controlled) return null;
  const blockAll = blocksAllBackgroundNetwork(settings);
  const isDefault =
    settings.blockBackgroundNetwork === DEFAULT_SERVER_SETTINGS.blockBackgroundNetwork &&
    Equal.equals(
      settings.backgroundNetworkOverrides,
      DEFAULT_SERVER_SETTINGS.backgroundNetworkOverrides,
    );

  return (
    <SettingsRow
      {...searchableSetting(SEARCH_ID)}
      serverScoped
      settingKeys={[...SETTING_KEYS]}
      description={gt`Block every network contact that you did not start. Off keeps the recommended kinds: T3 Code and provider updates and kitshn on, T3 Connect and usage telemetry off. Turns, git, pull requests, a manual update check and paired environments always work. Change single kinds under Advanced.`}
      status={isDefault || blockAll ? null : gt`Custom kinds under Advanced.`}
      resetAction={
        mixed || !isDefault ? (
          <SettingResetButton
            ariaLabel={gt`Reset Block background network contact to default`}
            onClick={() => updateSettings(backgroundNetworkMainSwitch(false))}
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={[...SETTING_KEYS]}
          checked={blockAll}
          // On blocks every kind; off goes back to the recommended kinds.
          onCheckedChange={(checked) =>
            updateSettings(backgroundNetworkMainSwitch(Boolean(checked)))
          }
          aria-label={gt`Block background network contact`}
        />
      }
    >
      <AdvancedSettings targetIds={[]}>
        <BackgroundNetworkContactRows
          settings={settings}
          blockingOrganization={(contact) => blockingPolicy(contact)?.organization}
          lockedKind={(contact) => lockingPolicy(contact) !== undefined}
          mixedKind={kindMixed}
          disabled={false}
          // One kind against each server's own record, so quick switches keep each other.
          onChange={(contact, blocked) =>
            updateSettings({ setBackgroundNetworkKind: { contact, blocked } })
          }
        />
      </AdvancedSettings>
    </SettingsRow>
  );
}

/**
 * Fork: the reverse state of a feature that "Block background network contact" turns off. Shows
 * why the feature is off, with Allow for this kind and a link to the setting. A managed policy
 * that blocks the kind leaves only its message: users cannot allow it.
 */
export function BackgroundNetworkBlockedNotice({
  contact,
}: {
  readonly contact: BackgroundNetworkContact;
}) {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const policy = useBlockingPolicy()(contact);
  const lockingPolicy = useLockingPolicy()(contact);
  const controlled = useBackgroundNetworkControl();
  if (!controlled || allowsBackgroundNetwork(settings, contact, policy)) return null;
  // A limit blocks the kind; a setting lock refuses the Allow write. Either way it is the policy.
  const managedBy = policy ?? lockingPolicy;
  if (managedBy !== undefined) {
    return (
      <div className="text-xs text-muted-foreground">
        {gt`Off. Set by your organization's policy (${{ organization: managedBy.organization }}).`}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <T>
        <span>Off: Block background network contact blocks this.</span>
      </T>
      <Button
        size="compact"
        variant="outline"
        onClick={() => updateSettings({ setBackgroundNetworkKind: { contact, blocked: false } })}
      >
        <T context="verb, allows a network contact">Allow</T>
      </Button>
      <Button
        size="compact"
        variant="ghost"
        render={
          <Link
            to="/settings/connections"
            hash={SEARCH_ID}
            hashScrollIntoView={false}
            state={{ settingsTargetHighlight: true }}
          />
        }
      >
        <T>Open setting</T>
      </Button>
    </div>
  );
}
