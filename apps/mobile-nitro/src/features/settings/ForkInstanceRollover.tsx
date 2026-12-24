import { useAtomValue } from "@effect/atom-react";
import {
  editRolloverGroups,
  INSTANCE_ROLLOVER_COPY as COPY,
  type RolloverEdit,
  type RolloverGroupView,
  rolloverEditor,
  rolloverMemberActions,
  rolloverMemberEdit,
} from "@t3tools/client-runtime/fork/instanceRolloverGroups";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { type MenuItem, MenuOverlay } from "../../ui/MenuButton.tsx";
import { prompt } from "../../ui/uikit.ts";
import { ToggleRow, ValueRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";
import type { ScopedMobileSettingsTarget } from "./scopedServerSettings.ts";

type Target = ScopedMobileSettingsTarget<SettingsTarget>;
/** Saves one setting of one machine through the write queue of the page. */
type Save = (target: Target, patch: NonNullable<ServerSettingsPatch["instanceRollover"]>) => void;

/** Fork: the switch of `instanceRollover`, for every selected machine. */
export function ForkInstanceRolloverSwitch(props: {
  readonly targets: ReadonlyArray<Target>;
  readonly disabled: boolean;
  readonly write: (patch: ServerSettingsPatch) => void;
}) {
  const m = useMessages();
  const values = new Set(props.targets.map((target) => target.settings.instanceRollover.enabled));
  return (
    <ToggleRow
      title={m(COPY.title)}
      description={m(COPY.description)}
      value={values.size === 1 ? values.has(true) : null}
      disabled={props.disabled}
      onChange={(enabled) => props.write({ instanceRollover: { enabled } })}
    />
  );
}

const menuItem = (item: Pick<MenuItem, "id" | "title" | "destructive">): MenuItem => ({
  ...item,
  group: "",
  on: false,
});

/** Fork: the instance groups, which belong to one machine each. */
export function ForkInstanceRolloverGroups(props: {
  readonly targets: ReadonlyArray<Target>;
  readonly disabled: boolean;
  readonly save: Save;
}) {
  return props.targets.map((target) => (
    <MachineGroups
      key={target.environment.environmentId}
      target={target}
      labelled={props.targets.length > 1}
      disabled={props.disabled}
      save={props.save}
    />
  ));
}

function MachineGroups(props: {
  readonly target: Target;
  readonly labelled: boolean;
  readonly disabled: boolean;
  readonly save: Save;
}) {
  const m = useMessages();
  const { target, disabled } = props;
  const { environmentId, label } = target.environment;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const editor = rolloverEditor(target.settings, providers);
  const edit = (change: RolloverEdit) =>
    props.save(target, { groups: editRolloverGroups(editor, change) });
  const rename = async (group: RolloverGroupView) => {
    const name = await prompt({
      title: m(COPY.groupName),
      initialValue: group.name,
      confirmText: m(msg("Save")),
    });
    if (name !== undefined) edit({ type: "rename", group: group.id, name });
  };
  const empty = editor.groups.length === 0 && editor.startable.length === 0;
  const title = m(COPY.groups);

  return (
    <GroupedSection
      title={props.labelled ? `${title} · ${label}` : title}
      footer={m(empty ? COPY.noGroups : COPY.groupsDescription)}
      separated
    >
      {editor.groups.flatMap((group) => [
        <ValueRow
          key={`name:${group.id}`}
          label={m(COPY.groupName)}
          value={group.name}
          chevron="right"
          disabled={disabled}
          onPress={() => void rename(group)}
        />,
        ...group.members.map(({ instanceId, name }, position) => (
          <ValueRow
            key={instanceId}
            label={name}
            value={`${position + 1}`}
            chevron="down"
            disabled={disabled}
            menu={
              <MenuOverlay
                accessibilityTitle={name}
                items={rolloverMemberActions(group, position).map((action) =>
                  menuItem({
                    id: action.id,
                    title: m(action.title),
                    destructive: action.id === "remove",
                  }),
                )}
                onSelect={(id) => edit(rolloverMemberEdit(instanceId, id))}
              />
            }
          />
        )),
        ...(group.addable.length === 0
          ? []
          : [
              <ValueRow
                key={`add:${group.id}`}
                label={m(COPY.addInstance)}
                value=""
                chevron="down"
                disabled={disabled}
                menu={
                  <MenuOverlay
                    accessibilityTitle={m(COPY.addInstance)}
                    items={group.addable.map((member) =>
                      menuItem({ id: member.instanceId, title: member.name }),
                    )}
                    onSelect={(id) => {
                      const added = group.addable.find((member) => member.instanceId === id);
                      if (added)
                        edit({ type: "add", group: group.id, instanceId: added.instanceId });
                    }}
                  />
                }
              />,
            ]),
      ])}
      {editor.startable.length === 0 ? null : (
        <ValueRow
          label={m(COPY.addGroup)}
          value=""
          chevron="down"
          disabled={disabled}
          menu={
            <MenuOverlay
              accessibilityTitle={m(COPY.addGroup)}
              items={editor.startable.map((group) =>
                menuItem({ id: group.driver, title: group.provider }),
              )}
              onSelect={(id) => {
                const started = editor.startable.find((group) => group.driver === id);
                if (started) edit({ type: "start", driver: started.driver, id: randomUUID() });
              }}
            />
          }
        />
      )}
    </GroupedSection>
  );
}
