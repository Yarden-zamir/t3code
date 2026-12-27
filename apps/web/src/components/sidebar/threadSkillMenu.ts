import {
  readThreadSkills,
  scanThreadSkills,
  sendSkillToThread,
  skillSendNotice,
  threadSkillBlock,
} from "@t3tools/client-runtime/fork/pinnedSkills";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { commandForSkill, skillNameFromCommand } from "@t3tools/contracts/forkKeybindings";
import type { ContextMenuItem, LocalApi } from "@t3tools/contracts/ipc";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { type M, msg } from "gt-react";

import { getClientSettings } from "../../hooks/useSettings";
import { newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readProjects } from "../../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../../state/environments";
import { togglePinnedSkill } from "../../state/pinnedSkills";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { toastManager } from "../ui/toast";

const SKILL_ID = "fork-skill:";
const commands = {
  registry: appAtomRegistry,
  refreshProviders: serverEnvironment.refreshProviders,
  startTurn: threadEnvironment.startTurn,
};
/** What the own menu of a skill entry reads: it opens inside the last thread menu. */
let menu: { readonly environmentId: EnvironmentId; readonly m: M } | null = null;

/** "Pin as button" or "Unpin" for the own menu of a skill entry, which a key opens too. */
export function skillPinEntry(command: KeybindingCommand) {
  const name = skillNameFromCommand(command);
  if (name === null || menu === null) return null;
  const { environmentId, m } = menu;
  if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return null;
  const settings = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
  const pinned = settings?.pinnedSkills.includes(name) === true;
  return {
    label: pinned
      ? m(msg({ context: "verb, removes the button of a skill" })`Unpin`)
      : m(msg("Pin as button")),
    pinned,
    run: () => void togglePinnedSkill(environmentId, name),
  };
}

function skillItem(name: string, label: string): ContextMenuItem {
  const keybindingCommand = commandForSkill(name);
  return { id: `${SKILL_ID}${name}`, label, ...(keybindingCommand && { keybindingCommand }) };
}

function readSkills(thread: EnvironmentThreadShell) {
  const { environmentId, projectId } = thread;
  const project = readProjects().find(
    (entry) => entry.environmentId === environmentId && entry.id === projectId,
  );
  const settings = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
  const providers = readEnvironmentProviders(environmentId) ?? [];
  return readThreadSkills(thread, project?.workspaceRoot, settings && { providers, settings });
}

const readBlock = (thread: EnvironmentThreadShell) =>
  threadSkillBlock(thread, {
    connected: readEnvironment(thread.environmentId)?.connection.phase === "connected",
    canOperate: readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  });

/**
 * The pinned skills, then every skill of one thread. A pin in a folder without a known skill list
 * shows too: the send scans the folder first and sends nothing when the skill is not there.
 */
function skillItems(threads: ReadonlyArray<EnvironmentThreadShell>, m: M): ContextMenuItem[] {
  const skills = m(msg({ context: "submenu, the agent skills of a thread" })`Skills`);
  const open = threads.filter((thread) => readBlock(thread) === null);
  const [first] = threads;
  if (first === undefined) return [];
  if (open.length === 0) {
    const detail = m(readBlock(first) ?? "");
    return [{ id: "fork-skills", label: skills, detail, disabled: true }];
  }
  const names = new Map(
    open.flatMap((thread) => readSkills(thread).pins.map((pin) => [pin.name, pin.label] as const)),
  );
  const pins = [...names].map(([name, label]) => ({
    ...skillItem(name, threads.length === 1 ? label : `${label} (${open.length})`),
    icon: "box",
  }));
  if (threads.length > 1) return pins;
  const { known, cwd } = readSkills(first);
  // The next opening shows the list; a failed scan leaves the row as it is.
  if (known === null) void scanThreadSkills({ ...commands, thread: first, cwd });
  if (known?.length === 0) return pins;
  const children = known?.map((skill) =>
    skillItem(skill.name, formatProviderSkillDisplayName(skill)),
  ) ?? [{ id: "fork-skills-loading", label: m(msg("Loading skills…")), disabled: true }];
  return [...pins, { id: "fork-skills", label: skills, children }];
}

async function send(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  name: string,
  m: M,
  openThread: ((ref: ScopedThreadRef) => void) | undefined,
): Promise<void> {
  const results = await Promise.all(
    threads
      .filter((thread) => readBlock(thread) === null)
      .map((thread) =>
        sendSkillToThread({
          ...commands,
          thread,
          ...readSkills(thread),
          name,
          messageId: newMessageId(),
          followUpBehavior: getClientSettings().followUpBehavior,
        }),
      ),
  );
  const sent = results.filter((result) => result?._tag === "Success").length;
  const failure = results.find((result) => result?._tag === "Failure");
  const description =
    failure?._tag === "Failure"
      ? { description: thrownErrorMessage(squashAtomCommandFailure(failure), m) }
      : {};
  const [thread] = threads;
  if (threads.length > 1 || thread === undefined) {
    toastManager.add({
      type: sent === threads.length ? "success" : "warning",
      title: m(msg`Sent ${{ name }} to ${{ sent }} of ${{ total: threads.length }} threads`),
      ...description,
    });
    return;
  }
  const [result] = results;
  if (result === undefined) return;
  toastManager.add({
    type: sent === 1 ? "success" : failure ? "error" : "info",
    title: m(skillSendNotice(result, name, thread.title)),
    ...description,
    ...(sent === 1 &&
      openThread && {
        actionProps: {
          children: m(msg({ context: "verb, opens a thread" })`Open`),
          onClick: () => openThread(scopeThreadRef(thread.environmentId, thread.id)),
        },
      }),
  });
}

/**
 * Fork: a thread menu with the skills of `threads`, before Rename, or before Delete in the menu of
 * several threads. A picked skill is sent here and reads as no pick for the caller.
 */
export function withPinnedSkills(
  api: LocalApi,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  m: M,
  /** Omitted where the thread is open already, so the message offers no "Open". */
  openThread?: (ref: ScopedThreadRef) => void,
): LocalApi {
  const show: LocalApi["contextMenu"]["show"] = async <T extends string>(
    items: readonly ContextMenuItem<T>[],
    ...rest: [{ x: number; y: number }?, ("mouse" | "keyboard")?, { minWidth: number }?]
  ): Promise<T | null> => {
    const at = items.findIndex((item) => item.id === "rename" || item.id === "delete");
    const skills = at < 0 ? [] : skillItems(threads, m);
    const [first, ...others] = skills;
    if (first === undefined) return api.contextMenu.show(items, ...rest);
    const [only, ...more] = threads;
    menu = only && more.length === 0 ? { environmentId: only.environmentId, m } : null;
    const picked = await api.contextMenu.show<string>(
      [...items.slice(0, at), { ...first, separatorBefore: at > 0 }, ...others, ...items.slice(at)],
      ...rest,
    );
    if (picked?.startsWith(SKILL_ID) !== true) return picked as T | null;
    void send(threads, picked.slice(SKILL_ID.length), m, openThread);
    return null;
  };
  return { ...api, contextMenu: { ...api.contextMenu, show } };
}
