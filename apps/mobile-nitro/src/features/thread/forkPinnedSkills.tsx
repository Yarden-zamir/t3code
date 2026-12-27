/**
 * Fork: the pinned skills in the Nitro client (the server setting `pinnedSkills`): a chip row in
 * the composer, and entries in the menu of a thread. Web and desktop pin and unpin them.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  readThreadSkills,
  sendSkillToThread,
  skillSendNotice,
  threadSkillBlock,
} from "@t3tools/client-runtime/fork/pinnedSkills";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { View } from "nitro-ui-renderer";

import { m } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { readPreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { environmentProjects, threadEnvironment } from "../../state/threads.ts";
import { MenuChips } from "../../ui/MenuChips.tsx";
import { showToast } from "../../ui/uikit.ts";

const SKILL_PREFIX = "fork-skill:";
const NO_PINS: ReadonlyArray<string> = [];
const NOTICE_MS = 4_000;

function readSkills(thread: EnvironmentThreadShell) {
  const { environmentId, projectId } = thread;
  const project = appAtomRegistry.get(
    environmentProjects.projectAtom({ environmentId, projectId }),
  );
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  return readThreadSkills(thread, project?.workspaceRoot, config);
}

/** Read when the menu opens, so the rows subscribe to nothing. */
export function threadSkillEntries(thread: EnvironmentThreadShell) {
  const { environmentId } = thread;
  const { pins } = readSkills(thread);
  const block = threadSkillBlock(thread, {
    connected:
      appAtomRegistry.get(environmentPresentations.connectionPhaseAtom(environmentId)) ===
      "connected",
    canOperate: readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
  });
  return pins.map(({ name, label }) => ({
    id: `${SKILL_PREFIX}${name}`,
    title: label,
    systemImage: "cube",
    ...(block === null ? {} : { subtitle: m(block), disabled: true }),
  }));
}

/** True for an entry of `threadSkillEntries`, which this sends. */
export function handleThreadSkillEntry(thread: EnvironmentThreadShell, id: string): boolean {
  if (!id.startsWith(SKILL_PREFIX)) return false;
  const name = id.slice(SKILL_PREFIX.length);
  void sendSkillToThread({
    registry: appAtomRegistry,
    refreshProviders: serverEnvironment.refreshProviders,
    startTurn: threadEnvironment.startTurn,
    thread,
    ...readSkills(thread),
    name,
    messageId: MessageId.make(randomUUID()),
    followUpBehavior: readPreferences().followUpBehavior,
  }).then((result) => {
    const hide = showToast({
      message: m(skillSendNotice(result, name, thread.title)),
      actionTitle: "",
      inSidebar: true,
      onAction: () => {},
      onDismiss: () => {},
    });
    setTimeout(hide, NOTICE_MS);
  });
  return true;
}

/** `labels` holds the skills that the composer's provider has, by name. */
export function PinnedSkillRow(props: {
  readonly environmentId: EnvironmentId;
  readonly labels: ReadonlyMap<string, string>;
  readonly enabled: boolean;
  readonly onSend: (name: string) => void;
}) {
  const pins = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(props.environmentId)?.settings.pinnedSkills ?? NO_PINS,
  );
  const chips = pins.flatMap((name) => {
    const label = props.labels.get(name);
    if (label === undefined) return [];
    return [{ id: name, label, icon: "cube", onPress: () => props.enabled && props.onSend(name) }];
  });
  if (chips.length === 0) return null;
  return (
    <View style={{ opacity: props.enabled ? 1 : 0.45 }}>
      <MenuChips groups={chips} />
    </View>
  );
}
