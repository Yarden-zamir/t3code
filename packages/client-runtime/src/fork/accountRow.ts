/**
 * Fork: the row "Account" of a model picker, the same on every client. It says where a thread
 * starts or runs. A thread that started can move to another account of its group from here.
 */
import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  type AccountFit,
  accountFits,
  accountGroupOf,
  type AccountInput,
  startingFit,
} from "@t3tools/shared/forkAccounts";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { type M, type Msg, msg } from "gt-i18n";

import { thrownErrorMessage } from "../errors/translatable.ts";
import { request } from "../rpc/client.ts";
import { type EnvironmentThreadShell, threadRuntimeIsActive } from "../state/models.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "../state/runtime.ts";
import {
  accountNameOf,
  accountStatus,
  type PickerThread,
  runningAccount,
} from "./accountPicker.ts";

type Move = { readonly threadId: ThreadId; readonly modelSelection: ModelSelection };

/** Moves a thread at once. The server refuses an account that cannot take it, with the reason. */
export const moveThreadToAccount = Effect.fn("EnvironmentCommands.moveThreadToAccount")(function* (
  input: Move,
) {
  const random = yield* SecureRandom.SecureRandom;
  const commandId = CommandId.make(yield* random.uuidV4());
  return yield* request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
    type: "provider.switch",
    commandId,
    ...input,
  });
});

const OBSTACLES: Partial<Record<NonNullable<AccountFit["obstacle"]>, Msg | string>> = {
  model: msg("Does not offer this model"),
  options: msg("Does not offer these model options"),
  "off-in-project": msg("Off in this project"),
};

interface AccountRowInput extends Pick<AccountInput, "projectId" | "cwd" | "now"> {
  readonly config: Pick<ServerConfig, "settings" | "providers"> | null | undefined;
  readonly selection: ModelSelection | null;
  readonly thread:
    | (PickerThread & Pick<EnvironmentThreadShell, "environmentId" | "id" | "worktreePath">)
    | null
    | undefined;
  readonly timeOf: (iso: string) => string;
  readonly resolve: M;
  readonly move: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Move;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly onFailure: (title: string, text: string) => void;
}

/** Undefined where no group is selected, and where one account leaves nothing to say. */
export function accountRow(input: AccountRowInput) {
  const { config, thread, timeOf, resolve } = input;
  // An older server sends no settings.
  if (!config?.settings?.instanceRollover?.groups.length || !input.selection) return undefined;
  const group = accountGroupOf(config.settings, input.selection.instanceId);
  if (group === undefined) return undefined;
  const running = runningAccount(thread);
  const own = group.instanceIds.find((id) => id === running);
  const cwd = thread?.worktreePath ?? input.cwd;
  const selection = own === undefined ? input.selection : thread!.modelSelection;
  const fits = accountFits({ ...input, ...config, cwd, selection }, group.instanceIds);
  const start = startingFit(fits);
  if (fits.length === 1 && (own !== undefined || start.hasRoom)) return undefined;

  const nameOf = (id: ProviderInstanceId) => accountNameOf(config, id, group.driver);
  const starts = () => {
    const account = nameOf(start.instanceId);
    if (start.hasRoom) return msg`Starts on ${{ account }} now`;
    if (start.obstacle !== undefined || start.state.kind !== "full")
      return msg`Starts on ${{ account }}`;
    return start.state.until === undefined
      ? msg("No room now, waits")
      : msg`No room now, waits until ${{ time: timeOf(start.state.until) }}`;
  };
  const isBusy = threadRuntimeIsActive(thread?.runtime);
  const moveTo = async (instanceId: ProviderInstanceId) => {
    const { environmentId, id: threadId, modelSelection } = thread!;
    const result = await input.move({
      environmentId,
      input: { threadId, modelSelection: { ...modelSelection, instanceId } },
    });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const text = thrownErrorMessage(squashAtomCommandFailure(result), resolve);
    input.onFailure(resolve(msg("The thread did not move")), text ?? "");
  };
  return {
    label: resolve(msg({ context: "which account runs the thread" })`Account`),
    value: own === undefined ? resolve(starts()) : nameOf(own),
    settings: resolve(msg("Account settings…")),
    /** What a person can do here, or why not now. */
    note: resolve(
      own === undefined
        ? msg("A new thread takes the first account that has room.")
        : isBusy
          ? msg("This turn ends on its account. You can move the thread after it.")
          : msg("Choose an account to move this thread to it now."),
    ),
    accounts: fits.map(({ instanceId, state, obstacle, isUnknown }) => ({
      id: instanceId as string,
      name: nameOf(instanceId),
      status: resolve(
        (obstacle && OBSTACLES[obstacle]) ??
          accountStatus(isUnknown && state.kind === "ready" ? { kind: "checking" } : state, timeOf),
      ),
      isOwn: instanceId === own,
      /** Only for an account that can take the thread now. */
      onMove:
        own === undefined || instanceId === own || isBusy || obstacle !== undefined
          ? undefined
          : () => void moveTo(instanceId),
    })),
  };
}
