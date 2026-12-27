import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import {
  PROVIDER_TYPE_IMAGE_MAX_BYTES,
  providerTypeIcon,
  providerTypeKey,
  withProviderTypeIcon,
} from "@t3tools/contracts/forkSettings";
import type { ProviderInstanceCustomIcon } from "@t3tools/contracts/projectIcon";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useShareServerSettingsToMachineMap } from "../../machineMap/shareSettings";
import { useMachineMapState } from "../../state/machineMap";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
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
  const configAtom = serverEnvironment.configValueAtom(props.environmentId);
  const config = useAtomValue(configAtom);
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const shareSettings = useShareServerSettingsToMachineMap();
  // An older server drops the setting without an error.
  const typeKey = config?.environment.capabilities.providerTypeIcons
    ? providerTypeKey(props.instance)
    : null;
  // A save shares the map of this machine, so its own value would replace the shared icons.
  const { state: kitshn } = useMachineMapState(typeKey === null ? null : props.environmentId);
  const ownKeys = kitshn?.ownServerKeys;
  const hasOwnMap = ownKeys?.includes("providerTypeIcons") === true;
  const mayShare = ownKeys !== undefined && !hasOwnMap;
  const { driver } = props.instance;
  const typeName = typeKey?.split(":")[1] ?? providerClients.get(driver)?.label ?? driver;
  const ownIcon = props.instance.customIcon ?? null;
  const typeIcon = providerTypeIcon(config?.settings.providerTypeIcons, typeKey);
  const icon = ownIcon ?? typeIcon;
  const updateOwn = (next: ProviderInstanceCustomIcon | null) => {
    const { customIcon: _omit, ...rest } = props.instance;
    props.onUpdate(next ? { ...rest, customIcon: next } : rest);
  };
  const updateType = (next: ProviderInstanceCustomIcon | null) => {
    if (typeKey === null) return;
    // The newest map that this client knows, so another machine's change of another kind stays.
    const latest = appAtomRegistry.get(configAtom)?.settings.providerTypeIcons ?? {};
    updateSettings(
      { providerTypeIcons: withProviderTypeIcon(latest, typeKey, next) },
      { onSaved: () => shareSettings(props.environmentId, ["providerTypeIcons"]) },
    );
  };
  const save = (next: ProviderInstanceCustomIcon | null) => {
    if (forType && !mayShare) return;
    (forType ? updateType : updateOwn)(next);
    setPickerOpen(false);
  };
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
            current={scopeIcon}
            saveBlocked={forType && !mayShare}
            draftKey={forType ? "type" : "account"}
            imageMaxKb={forType ? PROVIDER_TYPE_IMAGE_MAX_BYTES / 1024 : undefined}
            projectName={props.displayName}
            title={<T>Choose provider icon</T>}
            open
            onOpenChange={setPickerOpen}
            onSelect={save}
            header={
              typeKey === null ? null : (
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
                    <Toggle value="account" autoFocus={!forType}>
                      <T>This account</T>
                    </Toggle>
                    <Toggle
                      value="type"
                      autoFocus={forType}
                      disabled={!props.canWriteSettings || !mayShare}
                    >
                      {gt`All ${{ provider: typeName }} accounts`}
                    </Toggle>
                  </ToggleGroup>
                  <div className="flex min-h-7 items-center gap-2 text-xs text-muted-foreground">
                    {scopeIcon ? <ForkProviderCustomIcon icon={scopeIcon} /> : null}
                    <span className="min-w-0 flex-1">
                      {hasOwnMap
                        ? gt`This machine has its own icons for all accounts. To use the shared ones, clear providerTypeIcons with kitshn op t3.set_setting.`
                        : !mayShare
                          ? gt`An icon for all accounts needs an answer from kitshn first.`
                          : !forType
                            ? gt`Only for this account. It hides the initials.`
                            : kitshn?.joined
                              ? gt`Shown with initials on each account without its own icon. kitshn shares it with your other machines.`
                              : gt`Shown with initials on each account without its own icon. It stays on this machine.`}
                    </span>
                    {scopeIcon ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={forType && !mayShare}
                        onClick={() => save(null)}
                      >
                        <T>Reset</T>
                      </Button>
                    ) : null}
                  </div>
                </div>
              )
            }
          />
        </Suspense>
      ) : null}
    </>
  );
}
