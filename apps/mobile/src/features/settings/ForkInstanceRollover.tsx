import {
  editRolloverGroups,
  INSTANCE_ROLLOVER_COPY as COPY,
  type RolloverEdit,
  rolloverEditor,
  rolloverMemberActions,
  rolloverMemberEdit,
} from "@t3tools/client-runtime/fork/instanceRolloverGroups";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react-native";
import { Pressable } from "react-native";

import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSelectRow } from "./components/SettingsSelectRow";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useForkMobileSettings } from "./forkMobileSettings";
import { managedSettingReason, type ScopedMobileSettingsTarget } from "./settings-scoped-server";

type Capability = "fastWorktreeCheckout" | "deleteOldToolCalls" | "threadGroups";
/** Fork: the capabilities that a Labs switch of `ThreadSettingsSections` can ask for. */
export type MachineBetaCapability = Capability | "nestedSideChats";

/** The selected machines, locked while one of them does not let this device change the setting. */
function useRolloverTargets() {
  const { targets, disabled, projectSelected } = useForkMobileSettings();
  return {
    targets,
    projectSelected,
    disabled: disabled || managedSettingReason(targets, ["instanceRollover"]) !== undefined,
  };
}

function useSave() {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "instance rollover update",
    reportFailure: true,
  });
  return (
    target: ScopedMobileSettingsTarget,
    instanceRollover: NonNullable<
      Parameters<typeof updateSettings>[0]["input"]["patch"]["instanceRollover"]
    >,
  ) =>
    void updateSettings({
      environmentId: target.environment.environmentId,
      input: { patch: { instanceRollover } },
    });
}

/** Fork: the switch of `instanceRollover`, for every selected machine. */
export function Switch() {
  const { targets, disabled } = useRolloverTargets();
  const m = useMessages();
  const save = useSave();
  const values = new Set(targets.map((target) => target.settings.instanceRollover.enabled));
  return (
    <SettingsSwitchRow
      icon="arrow.left.arrow.right"
      label={m(COPY.title)}
      subtitle={m(COPY.description)}
      value={values.size === 1 ? values.has(true) : null}
      disabled={disabled}
      onValueChange={(enabled) => {
        for (const target of targets) save(target, { enabled });
      }}
    />
  );
}

/** Fork: the instance groups, which belong to one machine each. */
export function Groups() {
  const { targets, disabled, projectSelected } = useRolloverTargets();
  if (projectSelected) return null;
  return targets.map((target) => (
    <MachineGroups
      key={target.environment.environmentId}
      target={target}
      labelled={targets.length > 1}
      disabled={disabled}
    />
  ));
}

function MachineGroups(props: {
  readonly target: ScopedMobileSettingsTarget;
  readonly labelled: boolean;
  readonly disabled: boolean;
}) {
  const m = useMessages();
  const save = useSave();
  const { target, disabled } = props;
  const { environmentId, label } = target.environment;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const editor = rolloverEditor(target.settings, providers);
  const edit = (change: RolloverEdit) =>
    save(target, { groups: editRolloverGroups(editor, change) });
  const empty = editor.groups.length === 0 && editor.startable.length === 0;
  const title = m(COPY.groups);
  const adds =
    (row: string, actions: ReadonlyArray<{ id: string; title: string }>) =>
    (label: string, onSelect: (id: string) => void) => (
      <Menu
        key={row}
        actions={[...actions]}
        onPressAction={({ nativeEvent }) => onSelect(nativeEvent.event)}
      >
        <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}>
          <ListRowLayout icon="plus" label={label} disabled={disabled} />
        </Pressable>
      </Menu>
    );

  return (
    <SettingsSection
      title={props.labelled ? `${title} · ${label}` : title}
      footer={m(empty ? COPY.noGroups : COPY.groupsDescription)}
      separated
    >
      {editor.groups.flatMap((group, index) => [
        ...group.members.map(({ instanceId, name }, position) => (
          <SettingsSelectRow
            key={instanceId}
            label={name}
            value={`${group.provider} ${position + 1}`}
            actions={
              disabled
                ? []
                : rolloverMemberActions(group, position).map((action) => ({
                    id: action.id,
                    title: m(action.title),
                    ...(action.id === "remove" ? { attributes: { destructive: true } } : {}),
                  }))
            }
            onSelect={(id) => edit(rolloverMemberEdit(instanceId, id))}
          />
        )),
        ...(group.addable.length === 0
          ? []
          : [
              adds(
                `add:${group.members[0]?.instanceId}`,
                group.addable.map((member) => ({ id: member.instanceId, title: member.name })),
              )(m(COPY.addInstance), (id) => {
                const added = group.addable.find((member) => member.instanceId === id);
                if (added) edit({ type: "add", group: index, instanceId: added.instanceId });
              }),
            ]),
      ])}
      {editor.startable.length === 0
        ? null
        : adds(
            "start",
            editor.startable.map((group) => ({ id: group.driver, title: group.provider })),
          )(m(COPY.addGroup), (id) => {
            const started = editor.startable.find((group) => group.driver === id);
            if (started) edit({ type: "start", driver: started.driver });
          })}
    </SettingsSection>
  );
}
