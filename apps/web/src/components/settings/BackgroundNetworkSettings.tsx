import {
  allowsBackgroundNetwork,
  type BackgroundNetworkContact,
  type BackgroundNetworkOverrides,
  BackgroundNetworkContact as BackgroundNetworkContactSchema,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";

import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { AdvancedSettings } from "./AdvancedSettings";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const CONTACTS = BackgroundNetworkContactSchema.literals;
const SETTING_KEYS = ["blockBackgroundNetwork", "backgroundNetworkOverrides"] as const;
const SEARCH_ID = "block-background-network";
const CONTACT_LABELS = {
  telemetry: msg("Usage telemetry"),
  appUpdates: msg("Automatic update checks of T3 Code"),
  providerUpdates: msg("Provider update checks and model and price lists"),
  connect: msg("T3 Connect tunnel and sign-in at start"),
  kitshn: msg("kitshn registration at start"),
} satisfies Record<BackgroundNetworkContact, string>;

/** The overrides after one kind is set to `blocked`: a kind that matches the main switch follows it. */
function overridesWith(
  current: BackgroundNetworkOverrides,
  blockAll: boolean,
  contact: BackgroundNetworkContact,
  blocked: boolean,
): BackgroundNetworkOverrides {
  const { [contact]: _previous, ...others } = current;
  return blocked === blockAll ? others : { ...others, [contact]: blocked ? "block" : "allow" };
}

/** Fork: "Block background network contact", with one switch per kind under Advanced. */
export function BackgroundNetworkSettingsRow() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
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
          const blocked = !allowsBackgroundNetwork(settings, contact);
          const differs = settings.backgroundNetworkOverrides[contact] !== undefined;
          const label = m(CONTACT_LABELS[contact]);
          return (
            <label
              key={contact}
              className="flex min-h-10 items-center justify-between gap-4 px-3 py-2 text-xs sm:px-4"
            >
              <span className="min-w-0">
                <span className="text-foreground">{label}</span>
                <span className="block text-muted-foreground">
                  {blocked
                    ? differs
                      ? gt`Blocked, set here`
                      : gt`Blocked, follows the switch above`
                    : differs
                      ? gt`Allowed, set here`
                      : gt`Allowed, follows the switch above`}
                </span>
              </span>
              <Switch
                checked={blocked}
                disabled={mixed}
                onCheckedChange={(checked) =>
                  updateSettings({
                    backgroundNetworkOverrides: overridesWith(
                      settings.backgroundNetworkOverrides,
                      settings.blockBackgroundNetwork,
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
 * why the feature is off, with Allow for this kind and a link to the setting.
 */
export function BackgroundNetworkBlockedNotice({
  contact,
}: {
  readonly contact: BackgroundNetworkContact;
}) {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  if (allowsBackgroundNetwork(settings, contact)) return null;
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
            backgroundNetworkOverrides: overridesWith(
              settings.backgroundNetworkOverrides,
              settings.blockBackgroundNetwork,
              contact,
              false,
            ),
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
