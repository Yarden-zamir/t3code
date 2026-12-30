import {
  createThreadSkills,
  FOLDER_UNREADABLE,
  skillSendNotice,
} from "@t3tools/client-runtime/fork/pinnedSkills";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { commandForSkill } from "@t3tools/contracts/forkKeybindings";
import type { ContextMenuItem, ContextMenuSource, LocalApi } from "@t3tools/contracts/ipc";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { type M, msg } from "gt-react";

import { type ForkContextMenuItem, replaceForkContextMenuItems } from "../../forkContextMenu";
import { newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { togglePinnedSkill } from "../../state/pinnedSkills";
import { environmentPresentations } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { toastManager } from "../ui/toast";

const threadSkills = createThreadSkills({
  registry: appAtomRegistry,
  server: serverEnvironment,
  threads: threadEnvironment,
  shells: environmentThreadShells,
  projects: environmentProjects,
  presentations: environmentPresentations,
  hasScope: readEnvironmentScope,
  newMessageId,
});

/** The threads that a menu opened for, and what its skills need. */
export interface ThreadMenuTarget {
  readonly api: LocalApi;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly m: M;
  /** Omitted where the thread is open already, so the message offers no "Open". */
  readonly openThread?: (ref: ScopedThreadRef) => void;
  /** Where the skills go. Without it they come before Rename or Delete. */
  readonly skillsAt?: number;
  /** For the threads of a whole group: lists every skill, and asks before one goes out. */
  readonly group?: {
    readonly confirmSend: (
      name: string,
      threads: ReadonlyArray<EnvironmentThreadShell>,
    ) => Promise<boolean>;
    /** Read after the question, and again after the scan of a folder, which can be slow. */
    readonly has: (thread: EnvironmentThreadShell) => boolean;
  };
}

type SkillMenuItem = ForkContextMenuItem & { readonly run?: () => void };

type Scan = Awaited<ReturnType<typeof threadSkills.scan>>;
type Skills = ReadonlyArray<ServerProviderSkill>;

/**
 * The pinned skills, then every skill of the threads. `onScan` gets the folder of one thread, or
 * null. A thread without a picked skill refuses it.
 */
function skillItems(
  target: ThreadMenuTarget,
  onScan: (scanned: Scan, found?: Skills, isScanning?: boolean) => void,
  scanned?: Scan,
  found: Skills = [],
  isScanning = false,
): SkillMenuItem[] {
  const { threads, m } = target;
  const label = m(msg({ context: "submenu, the agent skills of a thread" })`Skills`);
  const states = threads.flatMap((thread) => threadSkills.read(thread, undefined, scanned) ?? []);
  const open = states.filter((state) => state.block === null);
  const [first] = states;
  if (first === undefined) return [];
  if (open.length === 0)
    return [{ id: "fork-skills", label, detail: m(first.block ?? ""), disabled: true }];
  const isGroup = target.group !== undefined;
  const many = isGroup || threads.length > 1;
  const skillItem = (name: string, title: string, sendTo: ThreadMenuTarget["threads"]) => ({
    id: `fork-skill:${name}`,
    label: many ? `${title} (${sendTo.length})` : title,
    keybindingCommand: commandForSkill(name),
    run: () => void send({ ...target, threads: sendTo }, name),
    // With several threads the pin has no single machine to belong to.
    ...(!many && { itemAction: () => pinAction(first.thread.environmentId, name, m) }),
  });
  const pinned = open.flatMap(({ pins, thread }) => pins.map((pin) => ({ ...pin, thread })));
  const pins = [...new Map(pinned.map((pin) => [pin.name, pin.label]))].map(([name, title]) => {
    const having = pinned.filter((pin) => pin.name === name).map((pin) => pin.thread);
    return { ...skillItem(name, title, having), icon: "box" };
  });
  if (many && !isGroup) return pins;
  if (many) {
    let left = 0;
    if (scanned === undefined) {
      // One folder for each agent of a machine: the skills of the user are in every folder.
      const agents = new Map(
        open.map((state) => {
          const { environmentId, modelSelection } = state.thread;
          return [`${environmentId}:${modelSelection.instanceId}`, state];
        }),
      );
      const all: ServerProviderSkill[] = [];
      for (const state of agents.values()) {
        if (state.known?.fresh === true) continue;
        left += 1;
        void threadSkills.scan(state).then((providers) => {
          all.push(...(threadSkills.read(state.thread, undefined, providers)?.known?.skills ?? []));
          left -= 1;
          onScan(null, all, left > 0);
        });
      }
    }
    const listed = [...open.flatMap(({ known }) => known?.skills ?? []), ...found];
    const skills = new Map(listed.map((skill) => [skill.name, skill]));
    const sendTo = open.map(({ thread }) => thread);
    const children = [...skills.values()].map((skill) => ({
      ...skillItem(skill.name, formatProviderSkillDisplayName(skill), sendTo),
      label: formatProviderSkillDisplayName(skill),
      // A pinned one has its own item above, for the machines that pin it.
      id: `fork-skill:all:${skill.name}`,
    }));
    const loading = { id: "fork-skills-loading", label: m(msg("Loading skills…")), disabled: true };
    if (children.length === 0 && left === 0 && !isScanning) return pins;
    return [
      ...pins,
      {
        id: "fork-skills",
        label: `${label} (${sendTo.length})`,
        children: children.length > 0 ? children : [loading],
      },
    ];
  }
  const { known, thread } = first;
  if (known?.fresh !== true && scanned === undefined) void threadSkills.scan(first).then(onScan);
  if (known?.skills.length === 0) return pins;
  const children = known?.skills.map((skill) =>
    skillItem(skill.name, formatProviderSkillDisplayName(skill), [thread]),
  ) ?? [
    {
      id: "fork-skills-loading",
      label: m(scanned === undefined ? msg("Loading skills…") : FOLDER_UNREADABLE),
      disabled: true,
    },
  ];
  return [...pins, { id: "fork-skills", label, children }];
}

/** "Pin as button" or "Unpin", for the own menu of a skill entry. */
function pinAction(environmentId: ScopedThreadRef["environmentId"], name: string, m: M) {
  if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return null;
  const settings = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
  const pinned = settings?.pinnedSkills.includes(name) === true;
  return {
    label: pinned
      ? m(msg({ context: "verb, removes the button of a skill" })`Unpin`)
      : m(msg("Pin as button")),
    icon: pinned ? "pin-off" : "pin",
    run: () => void togglePinnedSkill(environmentId, name),
  };
}

async function send(target: ThreadMenuTarget, name: string): Promise<void> {
  const { m, openThread, group } = target;
  const { threads } = target;
  if (group && !(await group.confirmSend(name, threads))) return;
  const results = await Promise.all(
    threads.map((thread) => threadSkills.send(thread, name, group && (() => group.has(thread)))),
  );
  const sent = results.filter((result) => result._tag === "Success").length;
  const failure = results.find((result) => result._tag === "Failure");
  const refused = results.find((result) => result._tag === "Refused");
  const [thread] = threads;
  const [result] = results;
  if (thread === undefined || result === undefined) return;
  const total = threads.length;
  toastManager.add({
    type: sent === total ? "success" : failure ? "error" : "info",
    title: m(
      total > 1
        ? msg`Sent ${{ name }} to ${{ sent }} of ${{ total }} threads`
        : skillSendNotice(result, name, thread.title),
    ),
    ...(failure
      ? { description: thrownErrorMessage(squashAtomCommandFailure(failure), m) }
      : refused && total > 1 && { description: m(refused.reason) }),
    ...(sent === 1 &&
      total === 1 &&
      openThread && {
        actionProps: {
          children: m(msg({ context: "verb, opens a thread" })`Open`),
          onClick: () => openThread(scopeThreadRef(thread.environmentId, thread.id)),
        },
      }),
  });
}

/**
 * Fork: shows a thread menu with the skills of its threads, before Rename, or before Delete in the
 * menu of several threads. A picked skill is sent here and reads as no pick for the caller.
 */
export async function showThreadMenu<T extends string>(
  target: ThreadMenuTarget,
  items: ReadonlyArray<ContextMenuItem<T>>,
  ...place: [{ x: number; y: number }?, ContextMenuSource?, { minWidth: number }?]
): Promise<T | null> {
  const at =
    target.skillsAt ?? items.findIndex((item) => item.id === "rename" || item.id === "delete");
  let skills: SkillMenuItem[] = [];
  const build = (...scan: Partial<Parameters<typeof onScan>>): ReadonlyArray<ContextMenuItem> => {
    skills = at < 0 ? [] : skillItems(target, onScan, ...scan);
    return [
      ...items.slice(0, at),
      ...skills.map((item, index) => ({ ...item, separatorBefore: at > 0 && index === 0 })),
      ...items.slice(at),
    ];
  };
  const onScan = (scanned: Scan, found?: Skills, isScanning?: boolean) => {
    const next = build(scanned, found, isScanning);
    replaceForkContextMenuItems(shown, next);
    shown = next;
  };
  let shown = build();
  const picked = await target.api.contextMenu.show(shown, ...place);
  const own: SkillMenuItem[] = skills.flatMap((item) => [item, ...(item.children ?? [])]);
  const skill = own.find((item) => item.id === picked);
  skill?.run?.();
  return skill ? null : (picked as T | null);
}
