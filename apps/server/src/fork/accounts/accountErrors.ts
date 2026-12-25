import { AccountError } from "@t3tools/contracts/forkInstanceRollover";
import * as Schema from "effect/Schema";

const MESSAGES: Record<AccountError["reason"], (detail: string) => string> = {
  "outside-home": (path) => `${path} is not a folder below the home folder of this server's user.`,
  "folder-in-use": (name) => `The account "${name}" already uses this folder.`,
  "folder-inside-account": (name) => `This folder and the one of the account "${name}" overlap.`,
  "not-a-folder": (path) => `${path} is a file.`,
  "other-files": (path) => `${path} holds other files and no Claude account.`,
  "parent-missing": (path) => `The folder ${path} does not exist.`,
  "unknown-account": (id) => `No account or group fits ${id}.`,
  "claude-only": () => "Only Claude accounts can be added here. Use Settings > Providers.",
  "first-unused": (name) =>
    `The account "${name}" has no folder yet. Sign in to it first, then add another one.`,
  windows: () => "Shared Claude folders need macOS or Linux. Use Settings > Providers.",
  failed: (detail) => detail,
};

export const accountError = (reason: AccountError["reason"], detail = "") =>
  new AccountError({ reason, detail, message: MESSAGES[reason](detail) });

const isAccountError = Schema.is(AccountError);

export const toAccountError = (cause: unknown): AccountError =>
  isAccountError(cause)
    ? cause
    : accountError("failed", cause instanceof Error ? cause.message : String(cause));
