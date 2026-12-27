import { AuthOrchestrationOperateScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { isTerminalThread } from "@t3tools/contracts/forkTerminalThreads";
import { scopeThreadRef } from "../environment/index.ts";
import {
  isProviderWorkspaceSnapshotCurrent,
  isProviderWorkspaceSnapshotPending,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderSkill,
} from "@t3tools/contracts/server";
import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type Msg, msg } from "gt-i18n";

import { dedupeProviderSkillsByName, isProviderSkillUserInvocable } from "../providerSkills.ts";
import type { ActiveTurnComposerAction } from "../state/composerDispatch.ts";
import { type EnvironmentThreadShell, threadRuntimeCanArchive } from "../state/models.ts";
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
  const available = invocableSkills(skills);
  return pins.flatMap((pin) => available.find((skill) => skill.name === pin) ?? []);
}

/** The message of a pinned skill. Text that names the skill already stays as it is. */
export function pinnedSkillPrompt(name: string, text: string): string {
  if ([...text.matchAll(SKILL_MENTION_PATTERN)].some((match) => match[2] === name)) return text;
  return text.trim().length === 0 ? `$${name}` : `$${name} ${text}`;
}

/**
 * How a skill joins a running turn. "auto" steers where the server can and queues elsewhere;
 * "steer" would interrupt a turn that cannot be steered (auto-delivery.fork.story.ts).
 */
export function skillDispatchMode(followUpBehavior: ActiveTurnComposerAction, running: boolean) {
  return running && followUpBehavior === "queue" ? "queue" : "auto";
}

/**
 * The skills of a folder, or null while they are unknown: a provider with a `catalogDigest` lists
 * them per folder, and its machine list can name skills that the folder does not have.
 */
export function folderSkills(provider: ServerProvider | undefined, cwd: string | null) {
  const folder = provider?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  if (folder === undefined && (provider === undefined || provider.catalogDigest !== undefined))
    return null;
  return {
    skills: invocableSkills((folder ?? provider)?.skills ?? []),
    fresh:
      folder === undefined ||
      (!isProviderWorkspaceSnapshotPending(folder) &&
        // oxlint-disable-next-line effecttsgo/global-date -- menus read this in plain callbacks
        isProviderWorkspaceSnapshotCurrent(folder, Date.now())),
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
  const pinned: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">> =
    known === null
      ? names.filter(canMentionSkill).map((name) => ({ name }))
      : resolvePinnedSkills(names, known.skills);
  const pins = pinned.map((skill) => ({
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
  readonly followUpBehavior: () => ActiveTurnComposerAction;
  readonly newMessageId: () => MessageId;
}) {
  const { registry } = client;

  /** The thread as it is now, not as its menu showed it. */
  const read = (
    { environmentId, id }: Pick<EnvironmentThreadShell, "environmentId" | "id">,
    environment = {
      connected:
        registry.get(client.presentations.connectionPhaseAtom(environmentId)) === "connected",
      canOperate: client.hasScope(environmentId, AuthOrchestrationOperateScope),
    },
  ) => {
    const thread = registry.get(client.shells.threadShellAtom(scopeThreadRef(environmentId, id)));
    if (thread === null) return null;
    const { projectId } = thread;
    const project = registry.get(client.projects.projectAtom({ environmentId, projectId }));
    const config = registry.get(client.server.configValueAtom(environmentId));
    return readThreadSkills(thread, project?.workspaceRoot, config, environment);
  };

  /** Asks the server for the skills of the thread's folder. The server config then holds them. */
  const scan = ({ thread, cwd }: ReturnType<typeof readThreadSkills>) =>
    runAtomCommand(
      registry,
      client.server.refreshProviders,
      {
        environmentId: thread.environmentId,
        input: { instanceId: thread.modelSelection.instanceId, ...(cwd && { cwd }) },
      },
      { reportFailure: false },
    );

  /**
   * Sends a skill to a thread that need not be open, and leaves its unsent draft alone. The thread
   * is read again after a scan of its folder, because an approval can arrive meanwhile. A name
   * that the thread does not have never goes out as plain text.
   */
  const send = async (
    target: Parameters<typeof read>[0],
    name: string,
  ): Promise<SkillSendResult> => {
    let state = read(target);
    let known = state?.known;
    if (state?.block === null && known?.fresh !== true) {
      const scanned = await scan(state);
      if (scanned._tag === "Failure") return scanned;
      state = read(target);
      const instanceId = state?.thread.modelSelection.instanceId;
      const provider = scanned.value.providers.find((entry) => entry.instanceId === instanceId);
      known = folderSkills(provider, state?.cwd ?? null);
    }
    if (state?.block) return { _tag: "Refused", reason: state.block };
    if (state === null || !known?.skills.some((skill) => skill.name === name))
      return { _tag: "Refused", reason: msg`This thread has no skill ${{ name }}` };
    const { id: threadId, runtime, runtimeMode, interactionMode } = state.thread;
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
          dispatchMode: skillDispatchMode(
            client.followUpBehavior(),
            !threadRuntimeCanArchive(runtime),
          ),
        },
      },
      { reportFailure: false },
    );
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
