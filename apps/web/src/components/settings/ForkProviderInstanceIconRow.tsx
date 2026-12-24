import type { ProviderInstanceCustomIcon } from "@t3tools/contracts/projectIcon";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { ForkProviderCustomIcon } from "../chat/ForkProviderCustomIcon";
import { Button } from "../ui/button";
import { ForkSettingMarker } from "./ForkSettingMarker";
import { FORK_FEATURES_DOC_URL } from "./forkSettingsCatalog";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

const ProjectIconPickerDialog = lazy(() =>
  import("./ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

/** Fork: the custom icon of a provider instance. It replaces the driver logo and its badge. */
export function ForkProviderInstanceIconRow(props: {
  readonly instance: ProviderInstanceConfig;
  readonly displayName: string;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => void;
}) {
  const gt = useGT();
  const [pickerOpen, setPickerOpen] = useState(false);
  const icon = props.instance.customIcon ?? null;
  const update = (next: ProviderInstanceCustomIcon | null) => {
    const { customIcon: _omit, ...rest } = props.instance;
    props.onUpdate(next ? { ...rest, customIcon: next } : rest);
  };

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
          icon?.kind === "lucide"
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
          icon ? (
            <SettingResetButton
              ariaLabel={gt`Reset provider icon to the driver logo`}
              disabled={props.readOnly}
              onClick={() => update(null)}
            />
          ) : null
        }
        control={
          <div className="flex items-center gap-2">
            {icon ? <ForkProviderCustomIcon icon={icon} compact={false} /> : null}
            <Button
              size="sm"
              variant="outline"
              type="button"
              aria-label={gt`Choose an icon for ${{ provider: props.displayName }}`}
              disabled={props.readOnly}
              onClick={() => setPickerOpen(true)}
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
          />
        </Suspense>
      ) : null}
    </>
  );
}
