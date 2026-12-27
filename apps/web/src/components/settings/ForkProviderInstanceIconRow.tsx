import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { providerTypeKey } from "@t3tools/contracts/forkSettings";
import type { ProviderInstanceCustomIcon } from "@t3tools/contracts/projectIcon";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useShareServerSettingsToMachineMap } from "../../machineMap/shareSettings";
import { ForkProviderCustomIcon } from "../chat/ForkProviderCustomIcon";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ForkSettingMarker } from "./ForkSettingMarker";
import { FORK_FEATURES_DOC_URL } from "./forkSettingsCatalog";
import { providerClients } from "./providerDriverMeta";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

const ProjectIconPickerDialog = lazy(() =>
  import("./ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

/** Fork: the icon of a provider instance, and the icon of its kind for instances without one. */
export function ForkProviderInstanceIconRow(props: {
  readonly environmentId: EnvironmentId;
  readonly instance: ProviderInstanceConfig;
  readonly displayName: string;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => void;
}) {
  const gt = useGT();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [forType, setForType] = useState(false);
  const typeIcons = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.providerTypeIcons,
  );
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const shareSettings = useShareServerSettingsToMachineMap();
  const typeKey = providerTypeKey(props.instance);
  const typeName =
    typeKey === props.instance.driver
      ? (providerClients.get(props.instance.driver)?.label ?? typeKey)
      : (typeKey?.slice(typeKey.indexOf(":") + 1) ?? "");
  const ownIcon = props.instance.customIcon ?? null;
  const typeIcon = (typeKey === null ? null : typeIcons[typeKey]) ?? null;
  const icon = ownIcon ?? typeIcon;
  const updateOwn = (next: ProviderInstanceCustomIcon | null) => {
    const { customIcon: _omit, ...rest } = props.instance;
    props.onUpdate(next ? { ...rest, customIcon: next } : rest);
  };
  const updateType = (next: ProviderInstanceCustomIcon | null) => {
    if (typeKey === null) return;
    // React Compiler takes no computed key in a destructuring.
    const rest = Object.fromEntries(Object.entries(typeIcons).filter(([key]) => key !== typeKey));
    updateSettings(
      { providerTypeIcons: next ? { ...rest, [typeKey]: next } : rest },
      { onSaved: () => shareSettings(props.environmentId, ["providerTypeIcons"]) },
    );
  };
  const update = forType ? updateType : updateOwn;
  const scopeIcon = forType ? typeIcon : ownIcon;

  return (
    <>
      <SettingsRow
        title={
          <span className="inline-flex items-center gap-1.5">
            <T>Icon</T>
            <ForkSettingMarker docsUrl={`${FORK_FEATURES_DOC_URL}#provider-instance-icons`} />
          </span>
        }
        description={
          !ownIcon && typeIcon
            ? gt`Icon of all ${{ provider: typeName }} accounts, with initials`
            : icon?.kind === "lucide"
              ? `${icon.name} · ${icon.color}`
              : icon?.kind === "monogram"
                ? `${icon.text} · ${icon.color}`
                : icon?.kind === "emoji"
                  ? icon.emoji
                  : icon?.kind === "image"
                    ? gt`Image`
                    : gt`Driver logo with initials`
        }
        resetAction={
          ownIcon ? (
            <SettingResetButton
              ariaLabel={gt`Reset the icon of this account`}
              disabled={props.readOnly}
              onClick={() => updateOwn(null)}
            />
          ) : null
        }
        control={
          <div className="flex items-center gap-2">
            {icon ? <ForkProviderCustomIcon icon={icon} /> : null}
            <Button
              size="sm"
              variant="outline"
              type="button"
              aria-label={gt`Choose an icon for ${{ provider: props.displayName }}`}
              disabled={props.readOnly}
              onClick={() => {
                setForType(false);
                setPickerOpen(true);
              }}
            >
              <T>Choose icon</T>
            </Button>
          </div>
        }
      />
      {pickerOpen && !props.readOnly ? (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            allowImage
            current={icon}
            projectName={props.displayName}
            title={<T>Choose provider icon</T>}
            open
            onOpenChange={setPickerOpen}
            onSelect={update}
          >
            {typeKey === null ? null : (
              <div className="mb-4 space-y-2">
                <ToggleGroup
                  aria-label={gt`Accounts that get the icon`}
                  variant="segmented"
                  className="w-full *:flex-1"
                  value={[forType ? "type" : "account"]}
                  onValueChange={([next]) => {
                    if (next !== undefined) setForType(next === "type");
                  }}
                >
                  <Toggle value="account">
                    <T>This account</T>
                  </Toggle>
                  <Toggle value="type" disabled={!props.canWriteSettings}>
                    {gt`All ${{ provider: typeName }} accounts`}
                  </Toggle>
                </ToggleGroup>
                <div className="flex min-h-7 items-center gap-2 text-xs text-muted-foreground">
                  {scopeIcon ? <ForkProviderCustomIcon icon={scopeIcon} /> : null}
                  <span className="min-w-0 flex-1">
                    {forType
                      ? gt`Shown with initials on each account without its own icon. kitshn shares it with your other machines.`
                      : gt`Only for this account. It hides the initials.`}
                  </span>
                  {scopeIcon ? (
                    <Button size="xs" variant="outline" onClick={() => update(null)}>
                      <T>Reset</T>
                    </Button>
                  ) : null}
                </div>
              </div>
            )}
          </ProjectIconPickerDialog>
        </Suspense>
      ) : null}
    </>
  );
}
