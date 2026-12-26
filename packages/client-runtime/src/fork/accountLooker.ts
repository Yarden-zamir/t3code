/** Fork: "Add account" looks at the folder while a person types, the same way on every client. */
import type {
  AccountAdded,
  AccountPlan,
  AddAccountInput,
} from "@t3tools/contracts/forkInstanceRollover";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type M, msg } from "gt-i18n";

import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "../state/runtime.ts";
import { accountErrorText } from "./accountsCopy.ts";

/** What the dialog shows below its fields. */
export type AccountLook =
  | { readonly kind: "none" }
  /** `plan` is the answer for the text before, which stays on screen while the next one comes. */
  | { readonly kind: "looking"; readonly plan: AccountPlan | null }
  | { readonly kind: "plan"; readonly plan: AccountPlan }
  | { readonly kind: "error"; readonly text: string };

export const NO_LOOK: AccountLook = { kind: "none" };

/** Long enough that a name is not looked up at each letter. */
const LOOK_DELAY_MS = 350;

export const accountFailureText = (
  result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  resolve: M,
): string => {
  const error = squashAtomCommandFailure(result);
  const text = accountErrorText(error);
  if (text !== undefined) return resolve(text);
  return error instanceof Error
    ? error.message
    : resolve(msg("The machine did not answer. Try again."));
};

export const accountInput = (
  beside: ProviderInstanceId,
  name: string,
  folder: string | null,
): AddAccountInput => ({
  with: beside,
  name: name.trim(),
  ...(folder?.trim() ? { folder: folder.trim() } : {}),
});

/** Asks after a pause in the typing. An answer that a later question overtook never shows. */
export function createAccountLooker(options: {
  readonly inspect: (input: AddAccountInput) => Promise<AtomCommandResult<AccountPlan, unknown>>;
  readonly show: (look: AccountLook) => void;
}) {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let plan: AccountPlan | null = null;
  return (input: AddAccountInput, resolve: M): void => {
    clearTimeout(timer);
    const id = ++last;
    if (input.name === "") {
      plan = null;
      return options.show(NO_LOOK);
    }
    options.show({ kind: "looking", plan });
    // oxlint-disable-next-line effecttsgo/global-timers -- a pause in the typing, outside any Effect
    timer = setTimeout(() => {
      void options.inspect(input).then((result) => {
        if (id !== last || isAtomCommandInterrupted(result)) return;
        plan = result._tag === "Success" ? result.value : null;
        options.show(
          result._tag === "Success"
            ? { kind: "plan", plan: result.value }
            : { kind: "error", text: accountFailureText(result, resolve) },
        );
      });
    }, LOOK_DELAY_MS);
  };
}

/** The new account when the call worked, or what to show instead. Null when it was cut off. */
export const addedAccount = (
  result: AtomCommandResult<AccountAdded, unknown>,
  resolve: M,
): AccountAdded | { readonly error: string } | null =>
  result._tag === "Success"
    ? result.value
    : isAtomCommandInterrupted(result)
      ? null
      : { error: accountFailureText(result, resolve) };
