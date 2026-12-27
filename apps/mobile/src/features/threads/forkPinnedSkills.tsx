/**
 * Fork: the pinned skills on the phone (the server setting `pinnedSkills`): a row in the composer,
 * and entries in the long-press menu of a thread. Web and desktop pin and unpin them.
 */
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import {
  createThreadSkills,
  pinnedSkillPrompt,
  resolvePinnedSkills,
  skillDispatchMode,
  skillSendNotice,
} from "@t3tools/client-runtime/fork/pinnedSkills";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type M, useGT, useMessages } from "gt-react-native";
import { useCallback, useMemo } from "react";
import { Platform, ToastAndroid } from "react-native";

import { ComposerInlineControl, ComposerToolbarScroller } from "../../components/ComposerToolbar";
import * as Dialog from "../../components/ui/Dialog";
import { DEFAULT_FOLLOW_UP_BEHAVIOR } from "../../lib/followUpBehavior";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentPresentations } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { useThreadTabMenu } from "./forkThreadTabMenu";

const SKILL_PREFIX = "fork-skill:";
const NO_PINS: ReadonlyArray<string> = [];

function readFollowUpBehavior() {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  const chosen = AsyncResult.isSuccess(preferences) && preferences.value.followUpBehavior;
  return chosen || DEFAULT_FOLLOW_UP_BEHAVIOR;
}

const threadSkills = createThreadSkills({
  registry: appAtomRegistry,
  server: serverEnvironment,
  threads: threadEnvironment,
  shells: environmentThreadShells,
  projects: environmentProjects,
  presentations: environmentPresentations,
  hasScope: readEnvironmentScope,
  followUpBehavior: readFollowUpBehavior,
  newMessageId: () => MessageId.make(uuidv4()),
});

async function sendSkill(thread: EnvironmentThreadShell, name: string, m: M): Promise<void> {
  const result = await threadSkills.send(thread, name);
  const notice = m(skillSendNotice(result, name, thread.title));
  if (result._tag === "Success" && Platform.OS === "android")
    ToastAndroid.show(notice, ToastAndroid.SHORT);
  else Dialog.alert(notice);
}

/** The fork entries of a thread row's menu. `handle` returns true for an event it took. */
export function useForkThreadMenu(thread: EnvironmentThreadShell) {
  const { items, handle: handleTab } = useThreadTabMenu(thread);
  const m = useMessages();
  const { environmentId } = thread;
  // Null without pins, so a config update then renders no row again.
  const config = useAtomValue(environmentServerConfigsAtom, (configs) => {
    const current = configs.get(environmentId);
    return current?.settings.pinnedSkills.length ? current : null;
  });
  const connected =
    useAtomValue(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected";
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const skills = useMemo<MenuAction[]>(() => {
    if (config === null) return [];
    const { block = null, pins = [] } = threadSkills.read(thread, { connected, canOperate }) ?? {};
    return pins.map(({ name, label }) => ({
      id: `${SKILL_PREFIX}${name}`,
      title: label,
      image: "cube",
      ...(block === null ? {} : { subtitle: m(block), attributes: { disabled: true } }),
    }));
  }, [config, connected, canOperate, thread, m]);
  const handle = useCallback(
    (event: string) => {
      if (!event.startsWith(SKILL_PREFIX)) return handleTab(event);
      void sendSkill(thread, event.slice(SKILL_PREFIX.length), m);
      return true;
    },
    [handleTab, thread, m],
  );
  return { items, skills, handle };
}

/** The stored draft of a composer with a skill before its text. */
export const draftWithSkill = (draftKey: string, name: string) =>
  pinnedSkillPrompt(name, getComposerDraftSnapshot(draftKey).text);

/** The pinned skills of the composer's provider, as one row that scrolls sideways. */
export function PinnedSkillRow(props: {
  readonly environmentId: EnvironmentId;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly disabled: boolean;
  readonly onSend: (name: string, mode: ReturnType<typeof skillDispatchMode>) => void;
}) {
  const gt = useGT();
  const pins = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(props.environmentId)?.settings.pinnedSkills ?? NO_PINS,
  );
  const pinned = resolvePinnedSkills(pins, props.skills);
  if (pinned.length === 0) return null;
  const send = (name: string) =>
    props.onSend(name, skillDispatchMode(readFollowUpBehavior(), true));
  return (
    <ComposerToolbarScroller>
      {pinned.map((skill) => (
        <ComposerInlineControl
          key={skill.name}
          icon="cube"
          label={formatProviderSkillDisplayName(skill)}
          accessibilityLabel={gt`Send skill ${{ name: formatProviderSkillDisplayName(skill) }}`}
          showChevron={false}
          disabled={props.disabled}
          onPress={() => send(skill.name)}
        />
      ))}
    </ComposerToolbarScroller>
  );
}
