import { AuthOrchestrationOperateScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { isTerminalThread } from "@t3tools/contracts/forkTerminalThreads";
import { scopeThreadRef } from "../environment/index.ts";
import {
  isProviderWorkspaceSnapshotCurrent,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderSkill,
} from "@t3tools/contracts/server";
import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import * as Effect from "effect/Effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type Msg, msg } from "gt-i18n";

import { dedupeProviderSkillsByName, isProviderSkillUserInvocable } from "../providerSkills.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import type { createEnvironmentPresentationAtoms } from "../state/presentation.ts";
import type { createEnvironmentProjectAtoms } from "../state/projects.ts";
import { type AtomCommandResult, runAtomCommand } from "../state/runtime.ts";
import type { createServerEnvironmentAtoms } from "../state/server.ts";
import type { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";
import type { createEnvironmentThreadShellAtoms } from "../state/threadShell.ts";

/**
 * Fork: pinned skills. A pin is a skill name in the server setting `pinnedSkills`, and a click
 * sends `$<name>`, the text that a person types. Only a skill that the thread has is ever sent.
 */

/** Whether `$<name>` in a message calls the skill of this name. Only such a skill can be pinned. */
export function canMentionSkill(name: string): boolean {
  const [mention] = `$${name}`.matchAll(SKILL_MENTION_PATTERN);
  return mention?.[2] === name;
}

/** The skills that a person may invoke with a `$` mention. */
export function invocableSkills(skills: ReadonlyArray<ServerProviderSkill>): ServerProviderSkill[] {
  return dedupeProviderSkillsByName(
    skills.filter((skill) => isProviderSkillUserInvocable(skill) && canMentionSkill(skill.name)),
  );
}

/** The pinned skills that `skills` has, in the order of the pins. */
export function resolvePinnedSkills(
  pins: ReadonlyArray<string>,
  skills: ReadonlyArray<ServerProviderSkill>,
): ServerProviderSkill[] {
  if (pins.length === 0) return [];
  const available = invocableSkills(skills);
  return [...new Set(pins)].flatMap((pin) => available.find((skill) => skill.name === pin) ?? []);
}

/** The message of a pinned skill. Text that names the skill already stays as it is. */
export function pinnedSkillPrompt(name: string, text: string): string {
  if ([...text.matchAll(SKILL_MENTION_PATTERN)].some((match) => match[2] === name)) return text;
  return text.trim().length === 0 ? `$${name}` : `$${name} ${text}`;
}

/**
 * The skills of a folder, or null while they are unknown. A provider with a `catalogDigest` lists
 * them per folder, and its machine list can name skills that the folder does not have. After a
 * failed scan the server sends that machine list as the folder's, with its commands pending.
 * Claude has no machine list, and reads the skills of a folder without the probe that can fail.
 */
export function folderSkills(provider: ServerProvider | undefined, cwd: string | null) {
  const folder = provider?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  const machine = provider?.catalogDigest === undefined ? provider : undefined;
  const list = folder ?? machine;
  const claude = provider?.driver === "claudeAgent" && list?.skills.length !== 0;
  if (list === undefined || (folder?.slashCommandsPending === true && !claude)) return null;
  return {
    skills: invocableSkills(list.skills),
    // oxlint-disable-next-line effecttsgo/global-date -- menus read this in plain callbacks
    fresh: folder === undefined || isProviderWorkspaceSnapshotCurrent(folder, Date.now()),
  };
}

/**
 * What a menu needs to know of a thread, as it is now. A pin in an unknown folder keeps its place,
 * because the send scans the folder first. `block` says why the thread takes no skill, as a
 * `msg()` string.
 */
export function readThreadSkills(
  thread: EnvironmentThreadShell,
  workspaceRoot: string | undefined,
  config: Pick<ServerConfig, "providers" | "settings"> | null | undefined,
  environment: { readonly connected: boolean; readonly canOperate: boolean },
) {
  const cwd = thread.worktreePath ?? workspaceRoot ?? null;
  const { instanceId } = thread.modelSelection;
  const known = folderSkills(
    config?.providers.find((entry) => entry.instanceId === instanceId),
    cwd,
  );
  const names = config?.settings.pinnedSkills ?? [];
  const skills = known?.skills ?? names.map((name) => ({ name, path: name, enabled: true }));
  const pins = resolvePinnedSkills(names, skills).map((skill) => ({
    name: skill.name,
    label: formatProviderSkillDisplayName(skill),
  }));
  return { thread, cwd, known, pins, block: threadSkillBlock(thread, environment) };
}

function threadSkillBlock(
  thread: EnvironmentThreadShell,
  environment: { readonly connected: boolean; readonly canOperate: boolean },
): string | null {
  if (!environment.connected) return msg("Machine is offline");
  if (!environment.canOperate) return msg("No permission");
  if (thread.archivedAt !== null) return msg("Thread is archived");
  if (isTerminalThread(thread)) return msg("Terminal thread");
  return thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null
    ? msg("Waiting for your answer")
    : null;
}

/** Why a scan gave no list: it failed, or took too long. */
export const FOLDER_UNREADABLE = msg("Could not read the skills of this folder");

type SkillSendResult =
  | AtomCommandResult<unknown, unknown>
  | { readonly _tag: "Refused"; readonly reason: string | Msg };

/** What the thread menus of a client do with skills. `client` holds the client's own atoms. */
export function createThreadSkills(client: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly server: ReturnType<typeof createServerEnvironmentAtoms>;
  readonly threads: ReturnType<typeof createThreadEnvironmentAtoms>;
  readonly shells: ReturnType<typeof createEnvironmentThreadShellAtoms>;
  readonly projects: ReturnType<typeof createEnvironmentProjectAtoms>;
  readonly presentations: ReturnType<typeof createEnvironmentPresentationAtoms>;
  readonly hasScope: (environmentId: EnvironmentId, scope: AuthEnvironmentScope) => boolean;
  readonly newMessageId: () => MessageId;
}) {
  const { registry } = client;

  /** The thread as it is now, not as its menu showed it. `scanned` stands in for the config. */
  const read = (
    { environmentId, id }: Pick<EnvironmentThreadShell, "environmentId" | "id">,
    environment = {
      connected:
        registry.get(client.presentations.connectionPhaseAtom(environmentId)) === "connected",
      canOperate: client.hasScope(environmentId, AuthOrchestrationOperateScope),
    },
    scanned: ServerConfig["providers"] | null = null,
  ) => {
    const thread = registry.get(client.shells.threadShellAtom(scopeThreadRef(environmentId, id)));
    if (thread === null) return null;
    const { projectId } = thread;
    const project = registry.get(client.projects.projectAtom({ environmentId, projectId }));
    const config = registry.get(client.server.configValueAtom(environmentId));
    const current = config && scanned ? { ...config, providers: scanned } : config;
    return readThreadSkills(thread, project?.workspaceRoot, current, environment);
  };

  /** Asks the server for the skills of the thread's folder. Null when it does not answer in time. */
  const scan = async ({ thread, cwd }: ReturnType<typeof readThreadSkills>) => {
    const { label, run } = client.server.refreshProviders;
    const { environmentId, modelSelection } = thread;
    const input = { instanceId: modelSelection.instanceId, ...(cwd && { cwd }) };
    const limited = (...args: Parameters<typeof run>) =>
      // Longer than the 25 seconds after which the server gives up on Claude's command probe.
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- every failure reads as null
      Effect.timeout(run(...args), "30 seconds");
    const result = await runAtomCommand(
      registry,
      { label, run: limited },
      { environmentId, input },
      { reportFailure: false },
    );
    return result._tag === "Success" ? result.value.providers : null;
  };

  /**
   * Sends a skill to a thread that need not be open, and leaves its unsent draft alone. The thread
   * is read again after a scan of its folder, because an approval can arrive meanwhile. A name
   * that the thread does not have never goes out as plain text. `isWanted` says whether the user
   * still means this thread, which was picked before the scan.
   */
  const sendOnce = async (
    target: Parameters<typeof read>[0],
    name: string,
    isWanted: () => boolean = () => true,
  ): Promise<SkillSendResult> => {
    let state = read(target);
    const refuse = (reason: string | Msg) => ({ _tag: "Refused", reason }) as const;
    if (state?.block === null && state.known?.fresh !== true && isWanted()) {
      const scanned = await scan(state);
      if (scanned === null) return refuse(FOLDER_UNREADABLE);
      state = read(target, undefined, scanned);
    }
    if (state?.block) return refuse(state.block);
    if (!isWanted()) return refuse(msg("Thread is no longer in this group"));
    if (state?.known === null) return refuse(FOLDER_UNREADABLE);
    if (!state?.known.skills.some((skill) => skill.name === name))
      return refuse(msg`This thread has no skill ${{ name }}`);
    const { id: threadId, runtimeMode, interactionMode } = state.thread;
    const messageId = client.newMessageId();
    return runAtomCommand(
      registry,
      client.threads.startTurn,
      {
        environmentId: target.environmentId,
        input: {
          threadId,
          message: { messageId, role: "user", text: `$${name}`, attachments: [] },
          runtimeMode,
          interactionMode,
          // Always queued: the server starts it at once in an idle thread, and only the server
          // knows of work that another device started. Any other mode can restart that turn.
          dispatchMode: "queue",
        },
      },
      { reportFailure: false },
    );
  };

  // A scan can take half a minute, and a second click in that time must not send again.
  const sending = new Set<string>();
  const send: typeof sendOnce = async (target, name, isWanted) => {
    const key = JSON.stringify([target.environmentId, target.id, name]);
    if (sending.has(key)) return { _tag: "Refused", reason: msg("Loading skills…") };
    sending.add(key);
    try {
      return await sendOnce(target, name, isWanted);
    } finally {
      sending.delete(key);
    }
  };

  return { read, scan, send };
}

/** The message after a skill went to one thread. It names the skill without the `$` that calls it. */
export function skillSendNotice(
  result: SkillSendResult,
  name: string,
  title: string,
): string | Msg {
  if (result._tag === "Refused") return result.reason;
  return result._tag === "Success"
    ? msg`Sent ${{ name }} to “${{ title }}”`
    : msg`Could not send ${{ name }}`;
}
