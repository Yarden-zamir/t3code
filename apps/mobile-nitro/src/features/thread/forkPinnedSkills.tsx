/**
 * Fork: the pinned skills in the Nitro client (the server setting `pinnedSkills`): a chip row in
 * the composer, and entries in the menu of a thread. Web and desktop pin and unpin them.
 */
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createThreadSkills,
  resolvePinnedSkills,
  skillSendNotice,
} from "@t3tools/client-runtime/fork/pinnedSkills";
import { resolveProviderSkillsForCwd } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { View } from "nitro-ui-renderer";

import { m } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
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
import { useUpNextSend } from "../upNext/forkUpNextSend.ts";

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
  newMessageId: () => MessageId.make(randomUUID()),
});

/** Read when the menu opens, so the rows subscribe to nothing. */
function threadSkillEntries(thread: EnvironmentThreadShell) {
  const { block = null, pins = [] } = threadSkills.read(thread) ?? {};
  return pins.map(({ name, label }) => ({
    id: `${SKILL_PREFIX}${name}`,
    title: label,
    systemImage: "cube",
    ...(block === null ? {} : { subtitle: m(block), disabled: true }),
  }));
}

/** The menu of a thread with its skills above "Select". */
export function withThreadSkills<Entry extends { readonly id?: string | undefined }>(
  menu: ReadonlyArray<Entry>,
  thread: EnvironmentThreadShell,
) {
  const at = menu.findIndex((entry) => entry.id === "select");
  return [...menu.slice(0, at), ...threadSkillEntries(thread), ...menu.slice(at)];
}

/** True for an entry of `threadSkillEntries`, which this sends. */
export function handleThreadSkillEntry(thread: EnvironmentThreadShell, id: string): boolean {
  if (!id.startsWith(SKILL_PREFIX)) return false;
  const name = id.slice(SKILL_PREFIX.length);
  void threadSkills.send(thread, name).then((result) => {
    const notice = m(skillSendNotice(result, name, thread.title));
    const hide = showToast({
      message:
        result._tag === "Failure" ? `${notice}: ${atomCommandFailureMessage(result, m)}` : notice,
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
  readonly threadRef: ScopedThreadRef;
  readonly provider: ServerProvider | null | undefined;
  readonly cwd: string | null;
  readonly enabled: boolean;
  /** The send of the composer. Without a skill it sends the message as it is. */
  readonly onSend: (followUp?: "queue", skill?: string) => Promise<void>;
}) {
  const { provider, cwd, enabled, onSend } = props;
  useUpNextSend(scopedThreadKey(props.threadRef), onSend);
  const pins = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(props.threadRef.environmentId)?.settings.pinnedSkills ?? NO_PINS,
  );
  const skills = resolvePinnedSkills(
    pins,
    provider ? resolveProviderSkillsForCwd(provider, cwd) : [],
  );
  if (skills.length === 0) return null;
  const chips = skills.map((skill) => ({
    id: skill.name,
    label: formatProviderSkillDisplayName(skill),
    icon: "cube",
    onPress: () => enabled && void onSend("queue", skill.name),
  }));
  return (
    <View style={{ opacity: enabled ? 1 : 0.45 }}>
      <MenuChips groups={chips} />
    </View>
  );
}
