import {
  allowsBackgroundNetwork,
  type BackgroundNetworkContact,
  BackgroundNetworkContact as BackgroundNetworkContactSchema,
  backgroundNetworkOverridesWith,
  backgroundNetworkPolicyBlock,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  BACKGROUND_NETWORK_CONTACT_LABELS,
  backgroundNetworkKindStatus,
} from "@t3tools/client-runtime/fork/backgroundNetwork";
import { part, plural, T, useGT, useMessages } from "gt-react";

import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { AdvancedSettings } from "./AdvancedSettings";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow, useSettingsTargetPolicies } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const CONTACTS = BackgroundNetworkContactSchema.literals;
const SETTING_KEYS = ["blockBackgroundNetwork", "backgroundNetworkOverrides"] as const;
const SEARCH_ID = "block-background-network";

/** The first policy of the settings targets that blocks `contact`, so it wins over the setting. */
function useBlockingPolicy() {
  const policies = useSettingsTargetPolicies();
  return (contact: BackgroundNetworkContact) =>
    policies.find((policy) => backgroundNetworkPolicyBlock(policy, contact) !== undefined);
}

/** Fork: "Block background network contact", with one switch per kind under Advanced. */
export function BackgroundNetworkSettingsRow() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const blockingPolicy = useBlockingPolicy();
  const mixed = useScopedSettingsMixed([...SETTING_KEYS]);
  const changedKinds = Object.keys(settings.backgroundNetworkOverrides).length;
  const isDefault =
    settings.blockBackgroundNetwork === DEFAULT_SERVER_SETTINGS.blockBackgroundNetwork &&
    changedKinds === 0;

  return (
    <SettingsRow
      {...searchableSetting(SEARCH_ID)}
      serverScoped
      settingKeys={[...SETTING_KEYS]}
      description={gt`T3 Code makes no network contact that you did not start: no telemetry, automatic update checks, T3 Connect or kitshn registration at start. Turns, git, pull requests, a manual update check and paired environments still work. Change single kinds under Advanced.`}
      status={
        changedKinds === 0
          ? null
          : gt`${plural({ count: changedKinds }, { one: part`${{ count: changedKinds }} kind differs from this switch under Advanced.`, other: part`${{ count: changedKinds }} kinds differ from this switch under Advanced.` })}`
      }
      resetAction={
        mixed || !isDefault ? (
          <SettingResetButton
            ariaLabel={gt`Reset Block background network contact to default`}
            onClick={() =>
              updateSettings({
                blockBackgroundNetwork: DEFAULT_SERVER_SETTINGS.blockBackgroundNetwork,
                backgroundNetworkOverrides: {},
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={[...SETTING_KEYS]}
          checked={settings.blockBackgroundNetwork}
          // The main switch sets every kind; Advanced changes single kinds after it.
          onCheckedChange={(checked) =>
            updateSettings({
              blockBackgroundNetwork: Boolean(checked),
              backgroundNetworkOverrides: {},
            })
          }
          aria-label={gt`Block background network contact`}
        />
      }
    >
      <AdvancedSettings targetIds={[]}>
        {CONTACTS.map((contact) => {
          const policy = blockingPolicy(contact);
          const blocked = !allowsBackgroundNetwork(settings, contact, policy);
          const differs = settings.backgroundNetworkOverrides[contact] !== undefined;
          const label = m(BACKGROUND_NETWORK_CONTACT_LABELS[contact]);
          return (
            <label
              key={contact}
              className="flex min-h-10 items-center justify-between gap-4 px-3 py-2 text-xs sm:px-4"
            >
              <span className="min-w-0">
                <span className="text-foreground">{label}</span>
                <span className="block text-muted-foreground">
                  {backgroundNetworkKindStatus(
                    { policyOrganization: policy?.organization, blocked, differs },
                    m,
                  )}
                </span>
                {contact === "connect" ? (
                  <span className="block text-muted-foreground">
                    <T>The desktop app applies a change to sign-in after a restart.</T>
                  </span>
                ) : null}
              </span>
              <Switch
                checked={blocked}
                disabled={mixed || policy !== undefined}
                onCheckedChange={(checked) =>
                  updateSettings({
                    backgroundNetworkOverrides: backgroundNetworkOverridesWith(
                      settings,
                      contact,
                      Boolean(checked),
                    ),
                  })
                }
                aria-label={gt`Block ${{ label }}`}
              />
            </label>
          );
        })}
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
  if (allowsBackgroundNetwork(settings, contact, policy)) return null;
  if (policy !== undefined) {
    return (
      <div className="text-xs text-muted-foreground">
        {gt`Off. Set by your organization's policy (${{ organization: policy.organization }}).`}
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
        onClick={() =>
          updateSettings({
            backgroundNetworkOverrides: backgroundNetworkOverridesWith(settings, contact, false),
          })
        }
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
