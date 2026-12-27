import type { MessageId } from "@t3tools/contracts/baseSchemas";
import { commandForSkill } from "@t3tools/contracts/forkKeybindings";
import { isTerminalThread } from "@t3tools/contracts/forkTerminalThreads";
import type { ServerConfig, ServerProvider, ServerProviderSkill } from "@t3tools/contracts/server";
import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type Msg, msg } from "gt-i18n";

import {
  dedupeProviderSkillsByName,
  isProviderSkillUserInvocable,
  resolveProviderSkillsForCwd,
} from "../providerSkills.ts";
import type { ActiveTurnComposerAction } from "../state/composerDispatch.ts";
import { type EnvironmentThreadShell, threadRuntimeCanArchive } from "../state/models.ts";
import { type AtomCommandResult, runAtomCommand } from "../state/runtime.ts";
import type { createServerEnvironmentAtoms } from "../state/server.ts";
import type { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";

/**
 * Fork: pinned skills. A pin is a skill name in the server setting `pinnedSkills`, and a click
 * sends `$<name>`, the text that a person types. Only a skill that the thread has is ever sent.
 */

/** The skills that a person may invoke and that a `$` mention can name. */
export function invocableSkills(skills: ReadonlyArray<ServerProviderSkill>): ServerProviderSkill[] {
  return dedupeProviderSkillsByName(
    skills.filter(
      (skill) => isProviderSkillUserInvocable(skill) && commandForSkill(skill.name) !== null,
    ),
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

/** Null while the folder is unknown: its provider lists skills per folder and has no scan yet. */
export function knownThreadSkills(
  provider: ServerProvider | undefined,
  cwd: string | null,
): ServerProviderSkill[] | null {
  if (provider === undefined) return null;
  const scanned = provider.workspaceSnapshots?.some((snapshot) => snapshot.cwd === cwd) === true;
  if (!scanned && provider.skills.length === 0) return null;
  return invocableSkills(resolveProviderSkillsForCwd(provider, cwd));
}

/**
 * What a thread menu knows of the thread's skills. A pin in a folder without a known list keeps its
 * place: `sendSkillToThread` scans the folder first and sends nothing when the skill is not there.
 */
export function readThreadSkills(
  thread: Pick<EnvironmentThreadShell, "worktreePath" | "modelSelection">,
  workspaceRoot: string | undefined,
  config: Pick<ServerConfig, "providers" | "settings"> | null | undefined,
) {
  const cwd = thread.worktreePath ?? workspaceRoot ?? null;
  const provider = config?.providers.find(
    (entry) => entry.instanceId === thread.modelSelection.instanceId,
  );
  const known = knownThreadSkills(provider, cwd);
  const names = config?.settings.pinnedSkills ?? [];
  const pins =
    known === null
      ? names.map((name) => ({ name, label: name }))
      : resolvePinnedSkills(names, known).map((skill) => ({
          name: skill.name,
          label: formatProviderSkillDisplayName(skill),
        }));
  return { cwd, known, pins };
}

/** Why a thread takes no skill from its menu, as a `msg()` string, or null. */
export function threadSkillBlock(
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

interface ThreadSkillInput {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly refreshProviders: ReturnType<typeof createServerEnvironmentAtoms>["refreshProviders"];
  readonly startTurn: ReturnType<typeof createThreadEnvironmentAtoms>["startTurn"];
  readonly thread: EnvironmentThreadShell;
  readonly cwd: string | null;
}

/** Asks the server for the skills of a thread's folder. The server config then holds them. */
export function scanThreadSkills(input: ThreadSkillInput) {
  const { environmentId, modelSelection } = input.thread;
  return runAtomCommand(
    input.registry,
    input.refreshProviders,
    {
      environmentId,
      input: {
        instanceId: modelSelection.instanceId,
        ...(input.cwd && { cwd: input.cwd }),
      },
    },
    { reportFailure: false },
  );
}

/**
 * Sends a skill to a thread that need not be open, and leaves its unsent draft alone. A folder
 * without a known skill list is scanned first. Null when the thread has no such skill: the name
 * never goes out as plain text.
 */
export async function sendSkillToThread(
  input: ThreadSkillInput & {
    readonly known: ReadonlyArray<ServerProviderSkill> | null;
    readonly name: string;
    readonly messageId: MessageId;
    readonly followUpBehavior: ActiveTurnComposerAction;
  },
): Promise<AtomCommandResult<unknown, unknown> | null> {
  const { thread, name } = input;
  let { known } = input;
  if (known === null) {
    const scan = await scanThreadSkills(input);
    if (scan._tag === "Failure") return scan;
    const { instanceId } = thread.modelSelection;
    const provider = scan.value.providers.find((entry) => entry.instanceId === instanceId);
    known = knownThreadSkills(provider, input.cwd);
  }
  if (known?.some((skill) => skill.name === name) !== true) return null;
  const queues = input.followUpBehavior === "queue" && !threadRuntimeCanArchive(thread.runtime);
  return runAtomCommand(
    input.registry,
    input.startTurn,
    {
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        message: { messageId: input.messageId, role: "user", text: `$${name}`, attachments: [] },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        // Only the server knows whether a thread that is not open can steer. "auto" queues where
        // it cannot; "steer" would interrupt that turn (auto-delivery.fork.story.ts).
        dispatchMode: queues ? "queue" : "auto",
      },
    },
    { reportFailure: false },
  );
}

/** The message after a skill went to one thread. It names the skill without the `$` that calls it. */
export function skillSendNotice(
  result: Awaited<ReturnType<typeof sendSkillToThread>>,
  name: string,
  title: string,
): string | Msg {
  if (result === null) return msg`This thread has no skill ${{ name }}`;
  return result._tag === "Success"
    ? msg`Sent ${{ name }} to “${{ title }}”`
    : msg`Could not send ${{ name }}`;
}
