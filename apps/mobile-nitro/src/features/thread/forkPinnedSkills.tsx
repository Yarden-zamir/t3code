/**
 * Fork: the pinned skills in the Nitro client (the server setting `pinnedSkills`): a chip row in
 * the composer, and entries in the menu of a thread. Web and desktop pin and unpin them.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  createThreadSkills,
  resolvePinnedSkills,
  skillDispatchMode,
  skillSendNotice,
} from "@t3tools/client-runtime/fork/pinnedSkills";
import { resolveProviderSkillsForCwd } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { type EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { View } from "nitro-ui-renderer";

import { m } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { readPreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import {
  environmentProjects,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { MenuChips } from "../../ui/MenuChips.tsx";
import { showToast } from "../../ui/uikit.ts";

export { pinnedSkillPrompt } from "@t3tools/client-runtime/fork/pinnedSkills";

const SKILL_PREFIX = "fork-skill:";
const NO_PINS: ReadonlyArray<string> = [];
const NOTICE_MS = 4_000;

const threadSkills = createThreadSkills({
  registry: appAtomRegistry,
  server: serverEnvironment,
  threads: threadEnvironment,
  shells: environmentThreadShells,
  projects: environmentProjects,
  presentations: environmentPresentations,
  hasScope: readEnvironmentScope,
  followUpBehavior: () => readPreferences().followUpBehavior,
  newMessageId: () => MessageId.make(randomUUID()),
});

/** Read when the menu opens, so the rows subscribe to nothing. */
export function threadSkillEntries(thread: EnvironmentThreadShell) {
  const { block = null, pins = [] } = threadSkills.read(thread) ?? {};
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
  void threadSkills.send(thread, name).then((result) => {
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

export function PinnedSkillRow(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider | null | undefined;
  readonly cwd: string | null;
  readonly enabled: boolean;
  readonly onSend: (name: string, mode: ReturnType<typeof skillDispatchMode>) => void;
}) {
  const { provider, cwd, enabled, onSend } = props;
  const pins = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(props.environmentId)?.settings.pinnedSkills ?? NO_PINS,
  );
  const skills = resolvePinnedSkills(
    pins,
    provider ? resolveProviderSkillsForCwd(provider, cwd) : [],
  );
  if (skills.length === 0) return null;
  const send = (name: string) =>
    onSend(name, skillDispatchMode(readPreferences().followUpBehavior, true));
  const chips = skills.map((skill) => ({
    id: skill.name,
    label: formatProviderSkillDisplayName(skill),
    icon: "cube",
    onPress: () => enabled && send(skill.name),
  }));
  return (
    <View style={{ opacity: enabled ? 1 : 0.45 }}>
      <MenuChips groups={chips} />
    </View>
  );
}
