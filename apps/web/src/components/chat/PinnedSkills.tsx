import { pinnedSkillPrompt, resolvePinnedSkills } from "@t3tools/client-runtime/fork/pinnedSkills";
import { resolveProviderSkillsForCwd } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { commandForSkill } from "@t3tools/contracts/forkKeybindings";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { useGT } from "gt-react";
import { BoxIcon, PinIcon, PinOffIcon } from "lucide-react";

import { openKeybindingsFor } from "../../keybindingsMenu";
import { showObjectMenu } from "../../objectMenu";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { togglePinnedSkill, usePinnedSkills } from "../../state/pinnedSkills";
import { ShortcutHint, useMenuItemShortcut } from "../focusLevels/ShortcutHint";
import { Button } from "../ui/button";
import { MenuItem } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import type { ForkComposerHandle } from "./forkComposerHandle";

/** The pinned skills of the composer's provider: one control block each, and their overflow items. */
export function usePinnedSkillControls(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceCwd: string | null;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly composerControlsCollapsed: boolean;
  readonly onPromptEdit: (edit: (prompt: string) => string) => void;
  readonly onSubmitCommand: ForkComposerHandle["submitCommand"];
}) {
  const { environmentId } = props;
  const { pins, canPin } = usePinnedSkills(environmentId);
  const provider = props.providerInstanceEntries.find(
    (entry) => entry.instanceId === props.selectedInstanceId,
  )?.snapshot;
  const skills =
    provider === undefined || pins.length === 0
      ? []
      : resolvePinnedSkills(pins, resolveProviderSkillsForCwd(provider, props.workspaceCwd));
  const run = (skill: ServerProviderSkill) => {
    const command = commandForSkill(skill.name);
    if (command !== null) props.onSubmitCommand(command);
  };
  return {
    blocks: skills.map((skill) => ({
      id: `skill:${skill.name}`,
      content: (
        <PinnedSkillButton
          skill={skill}
          size={props.composerControlsCollapsed ? "xs" : "sm"}
          onRun={() => run(skill)}
          onInsert={() => props.onPromptEdit((text) => `${pinnedSkillPrompt(skill.name, text)} `)}
          onUnpin={canPin ? () => void togglePinnedSkill(environmentId, skill.name) : null}
        />
      ),
    })),
    overflowItems: (hiddenCount: number) =>
      skills
        .slice(skills.length - hiddenCount)
        .map((skill) => (
          <PinnedSkillMenuItem key={skill.name} skill={skill} onRun={() => run(skill)} />
        )),
  };
}

function PinnedSkillButton(props: {
  readonly skill: ServerProviderSkill;
  readonly size: ComposerControlSize;
  readonly onRun: () => void;
  readonly onInsert: () => void;
  readonly onUnpin: (() => void) | null;
}) {
  const { skill } = props;
  const gt = useGT();
  const command = commandForSkill(skill.name);
  const label = formatProviderSkillDisplayName(skill);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ComposerControl
            size={props.size}
            data-pinned-skill={skill.name}
            aria-label={gt`Send skill ${{ name: label }}`}
            onClick={props.onRun}
            onContextMenu={(event) =>
              showObjectMenu(event, [
                command && {
                  label: gt`Keybindings…`,
                  icon: "keyboard",
                  run: () => openKeybindingsFor(command),
                },
                { label: gt`Insert without sending`, icon: "pencil", run: props.onInsert },
                props.onUnpin && {
                  label: gt({ context: "verb, removes the button of a skill" })`Unpin`,
                  icon: "pin-off",
                  run: props.onUnpin,
                },
              ])
            }
          />
        }
      >
        <ComposerControlIcon icon={BoxIcon} size={props.size} />
        <span className="max-w-40 truncate">{label}</span>
        <ShortcutHint command={command} />
      </TooltipTrigger>
      <TooltipPopup side="top">{skill.shortDescription ?? skill.description ?? label}</TooltipPopup>
    </Tooltip>
  );
}

function PinnedSkillMenuItem(props: {
  readonly skill: ServerProviderSkill;
  readonly onRun: () => void;
}) {
  const shortcut = useMenuItemShortcut(commandForSkill(props.skill.name) ?? undefined);
  return (
    <MenuItem onClick={props.onRun} {...shortcut.props}>
      <BoxIcon />
      {formatProviderSkillDisplayName(props.skill)}
      <span className="ms-auto ps-3">{shortcut.hint}</span>
    </MenuItem>
  );
}

/** The quiet action at the end of a skill row in the `$` menu. A press keeps the editor's focus. */
export function PinSkillAction(props: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly isActive: boolean;
}) {
  const gt = useGT();
  const { pins, canPin } = usePinnedSkills(props.environmentId);
  const pinned = pins.includes(props.name);
  if (!canPin) return null;
  return (
    <span
      className={
        props.isActive || pinned ? "-my-1 shrink-0" : "-my-1 hidden shrink-0 pointer-coarse:flex"
      }
    >
      <Button
        size="xs"
        variant="ghost-muted"
        tabIndex={-1}
        aria-pressed={pinned}
        onClick={(event) => {
          event.stopPropagation();
          void togglePinnedSkill(props.environmentId, props.name);
        }}
      >
        {pinned ? <PinOffIcon /> : <PinIcon />}
        <span className="max-sm:sr-only">
          {pinned
            ? gt({ context: "verb, removes the button of a skill" })`Unpin`
            : gt`Pin as button`}
        </span>
      </Button>
    </span>
  );
}
