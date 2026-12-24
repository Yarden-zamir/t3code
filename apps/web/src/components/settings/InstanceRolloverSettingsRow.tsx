import {
  editRolloverGroups,
  INSTANCE_ROLLOVER_COPY as COPY,
  type RolloverEdit,
  rolloverEditor,
  rolloverSwitchValue,
} from "@t3tools/client-runtime/fork/instanceRolloverGroups";
import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";

import type { EnvironmentPresentation } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useUpdateScopedSettings } from "./useScopedSettings";

/** Fork: `instanceRollover`. The switch follows the scope; the groups belong to one machine. */
export function InstanceRolloverSettingsRow() {
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const enabled = rolloverSwitchValue(useSettingsScope().targets);
  const updateSettings = useUpdateScopedSettings();
  const environments = useOptionalSettingsScope()?.connectedEnvironments ?? [];
  const writable = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("instance-rollover")}
      settingKeys={["instanceRollover"]}
      description={m(COPY.description)}
      control={
        <Switch
          mixed={enabled === null}
          checked={enabled ?? false}
          onCheckedChange={(checked) =>
            updateSettings({ instanceRollover: { enabled: Boolean(checked) } })
          }
          aria-label={m(COPY.title)}
        />
      }
    >
      {environments.map((environment) => (
        <InstanceGroups
          key={environment.environmentId}
          environment={environment}
          labelled={environments.length > 1}
          disabled={!writable.has(environment.environmentId)}
        />
      ))}
    </SettingsRow>
  );
}

function InstanceGroups(props: {
  readonly environment: EnvironmentPresentation;
  readonly labelled: boolean;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environment, disabled } = props;
  const { environmentId } = environment;
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: true });
  const { serverConfig } = environment;
  if (serverConfig === null) return null;
  const editor = rolloverEditor(serverConfig.settings, providers);
  const save = (edit: RolloverEdit) =>
    void updateSettings({
      environmentId,
      input: { patch: { instanceRollover: { groups: editRolloverGroups(editor, edit) } } },
    });
  const single =
    editor.groups.length === 0 && editor.startable.length === 1 ? editor.startable[0] : undefined;

  return (
    <div className="mt-3 flex flex-col gap-2 last:pb-3.5">
      <div className="text-xs text-muted-foreground">
        {props.labelled ? `${environment.label} · ` : ""}
        {editor.groups.length === 0 && editor.startable.length === 0
          ? m(COPY.noGroups)
          : m(COPY.groupsDescription)}
      </div>
      {editor.groups.map((group) => (
        <div key={group.id} className="overflow-hidden rounded-lg border border-border/60">
          <div className="flex min-h-8 items-center justify-between gap-2 border-b border-border/60 bg-muted/40 p-1.5">
            <DraftInput
              size="compact"
              className="max-w-56"
              value={group.name}
              disabled={disabled}
              aria-label={m(COPY.groupName)}
              onCommit={(name) => save({ type: "rename", group: group.id, name })}
            />
            {group.addable.length === 0 ? null : (
              <Menu>
                <MenuTrigger
                  disabled={disabled}
                  render={<Button type="button" size="xs" variant="ghost-muted" />}
                >
                  <PlusIcon />
                  {m(COPY.addInstance)}
                </MenuTrigger>
                <MenuPopup align="end">
                  {group.addable.map(({ instanceId, name }) => (
                    <MenuItem
                      key={instanceId}
                      onClick={() => save({ type: "add", group: group.id, instanceId })}
                    >
                      {name}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            )}
          </div>
          <ol
            aria-label={gt`Instances of ${{ group: group.name }}, preferred first`}
            className="divide-y divide-border/60"
          >
            {group.members.map(({ instanceId, name }, position) => (
              <li key={instanceId} className="flex items-center gap-2 py-1.5 ps-3 pe-1.5">
                <span className="w-4 text-xs tabular-nums text-muted-foreground">
                  {position + 1}
                </span>
                <span className="min-w-0 flex-1 text-sm break-words">{name}</span>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={disabled || position === 0}
                  aria-label={gt`Move ${{ name }} up`}
                  onClick={() => save({ type: "move", instanceId, steps: -1 })}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={disabled || position === group.members.length - 1}
                  aria-label={gt`Move ${{ name }} down`}
                  onClick={() => save({ type: "move", instanceId, steps: 1 })}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={disabled}
                  aria-label={gt`Remove ${{ name }} from the group`}
                  onClick={() => save({ type: "remove", instanceId })}
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ol>
        </div>
      ))}
      {single !== undefined ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="self-start"
          disabled={disabled}
          onClick={() => save({ type: "start", driver: single.driver, id: randomUUID() })}
        >
          <PlusIcon />
          {gt`Group the ${{ provider: single.provider }} instances`}
        </Button>
      ) : editor.startable.length > 0 ? (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            render={<Button type="button" size="xs" variant="outline" className="self-start" />}
          >
            <PlusIcon />
            {m(COPY.addGroup)}
          </MenuTrigger>
          <MenuPopup align="start">
            {editor.startable.map(({ driver, provider }) => (
              <MenuItem
                key={driver}
                onClick={() => save({ type: "start", driver, id: randomUUID() })}
              >
                {provider}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}
