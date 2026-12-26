/** Fork: the text of the accounts page and of "Add account", the same on every client. */
import type {
  AccountPart,
  AccountPartStatus,
  AccountPlan,
} from "@t3tools/contracts/forkInstanceRollover";
import { AccountError } from "@t3tools/contracts/forkInstanceRollover";
import * as Schema from "effect/Schema";
import { type Msg, msg } from "gt-i18n";

type Text = string | Msg;

export const ACCOUNTS_COPY = {
  title: msg("Accounts"),
  switch: msg("Continue on the next account"),
  switchDescription: msg(
    "When an account is full, its threads go on with the next account in the group that has room. The new account first reads much of the conversation again, which uses some of its limit once.",
  ),
  linkDescription: msg(
    "When an account is full, its threads can go on with another one of its group.",
  ),
  groups: msg("Groups"),
  groupsDescription: msg(
    "You choose a group for a thread. The thread starts on its first account that has room.",
  ),
  groupsDescriptionOff: msg(
    "You choose a group for a thread. The thread starts on its first account that has room, and stays there: the switch above is off.",
  ),
  ungrouped: msg("Not in a group"),
  ungroupedDescription: msg("A thread on one of these waits when its account is full."),
  showAddresses: msg("Show addresses"),
  hideAddresses: msg("Hide addresses"),
  addAccount: msg("Add account"),
  addGroup: msg("Add group"),
  signIn: msg("Sign in"),
  shareAgain: msg("Share again"),
  groupName: msg("Group name"),
  accountName: msg("Account name"),
  noAccounts: msg("No account is set up on this machine. Add one in Providers."),
  readOnly: msg("Your session on this machine cannot change its accounts."),
  name: msg("Name"),
  folder: msg("Folder for this account"),
  separate: msg("Separate for each account"),
  looking: msg("Looking at the folder…"),
  adding: msg("Adding…"),
  nameFirst: msg("Give the account a name. T3 Code then shows what it will do."),
} as const;

export interface AccountLine {
  /** `done`: true already. `change`: T3 Code does it now. `keep`: stays as it is. */
  readonly kind: "done" | "change" | "keep";
  readonly title: Text;
  /** Whole sentences, one for each part of the answer. */
  readonly texts: ReadonlyArray<Text>;
}

const SHARED: ReadonlyArray<{ readonly title: Text; readonly parts: ReadonlyArray<AccountPart> }> =
  [
    { title: msg("Conversations"), parts: ["projects"] },
    { title: msg("Settings, hooks and permissions"), parts: ["settings.json", "hooks"] },
    {
      title: msg("Skills, plugins, agents and commands"),
      parts: ["skills", "plugins", "agents", "commands"],
    },
    { title: msg("Instructions (CLAUDE.md)"), parts: ["CLAUDE.md"] },
    { title: msg("Claude Code keyboard shortcuts"), parts: ["keybindings.json"] },
  ];

const NOT_TOUCHED = msg(
  "Not shared. This folder has its own conversations, and T3 Code never touches them. A thread that moves here gets a copy of its messages.",
);

/** One short answer when all parts end the same way, else a sentence for each way with its parts. */
const sharedTexts = (parts: ReadonlyArray<AccountPartStatus>): Omit<AccountLine, "title"> => {
  const named = (...states: ReadonlyArray<AccountPartStatus["state"]>) =>
    parts.flatMap(({ part, state }) => (states.includes(state) ? [part] : [])).join(", ");
  const [now, already, elsewhere] = [named("free", "own"), named("shared"), named("elsewhere")];
  const kept = parts.flatMap(({ keptAs }) => (keptAs === undefined ? [] : [keptAs])).join(", ");
  if (named("own-conversations") !== "") return { kind: "keep", texts: [NOT_TOUCHED] };
  const kind = now !== "" ? "change" : already !== "" ? "done" : "keep";
  if (kept === "" && [now, already, elsewhere].filter(Boolean).length === 1) {
    const text = {
      change: msg("Shared from now on"),
      done: msg("Shared already"),
      keep: msg("Not shared. A link in this folder leads to another place."),
    }[kind];
    return { kind, texts: [text] };
  }
  return {
    kind,
    texts: [
      ...(now === "" ? [] : [msg`Shared from now on: ${{ parts: now }}.`]),
      ...(kept === "" ? [] : [msg`What the folder has now stays as ${{ files: kept }}.`]),
      ...(already === "" ? [] : [msg`Shared already: ${{ parts: already }}.`]),
      ...(elsewhere === ""
        ? []
        : [msg`Not shared, because a link leads to another place: ${{ parts: elsewhere }}.`]),
    ],
  };
};

/** What a new account shares with the first one, in the words of the dialog. */
export const sharedLines = ({ parts, firstName }: AccountPlan): ReadonlyArray<AccountLine> =>
  SHARED.flatMap(({ title, parts: names }) => {
    const present = parts.filter(({ part }) => names.includes(part));
    if (present.length > 0) return [{ title, ...sharedTexts(present) }];
    // Without its conversations, an account does not do what people add it for.
    return names.includes("projects")
      ? [
          {
            kind: "keep",
            title,
            texts: [
              msg`Not shared yet: ${{ account: firstName }} has no conversations. Use "Share again" later.`,
            ],
          },
        ]
      : [];
  });

export const SEPARATE_LINES: ReadonlyArray<AccountLine> = [
  { kind: "keep", title: msg("Sign-in and limits"), texts: [msg("Never shared")] },
  {
    kind: "keep",
    title: msg("Your own MCP servers"),
    texts: [msg("Never shared. T3 Code's own tools work on every account.")],
  },
];

/**
 * The first thing the dialog says: what the folder is, and whether a sign-in follows. It names the
 * address only where the page shows addresses now.
 */
export function planHeadline(
  { exists, signedIn }: AccountPlan,
  showAddress = false,
): { readonly title: Text; readonly text: Text } {
  if (!exists) {
    return {
      title: msg("T3 Code makes this folder."),
      text: msg("You sign in as the next step."),
    };
  }
  if (signedIn === null) {
    return {
      title: msg("This folder exists. T3 Code takes it over."),
      text: msg("You sign in as the next step."),
    };
  }
  return {
    title:
      signedIn.email === undefined || !showAddress
        ? msg("This folder exists and is signed in.")
        : msg`This folder exists and is signed in as ${{ address: signedIn.email }}.`,
    text: msg("T3 Code keeps its sign-in. You do not sign in again."),
  };
}

export const planWarning = ({ sameAs }: AccountPlan): Text | undefined =>
  sameAs === undefined
    ? undefined
    : msg`${{ account: sameAs }} has the same address, so both have the same limits. A group helps only with different accounts.`;

export const sharedTitle = ({ firstName }: AccountPlan): Text =>
  msg`Shared with ${{ account: firstName }}`;

const isAccountError = Schema.is(AccountError);

/** Why an account call failed, or undefined for an error of another kind. */
export function accountErrorText(error: unknown): Text | undefined {
  if (!isAccountError(error)) return undefined;
  const detail = error.detail ?? "";
  switch (error.reason) {
    case "outside-home":
      return msg(
        "Use a folder below your home folder on that machine, for example ~/.claude_work.",
      );
    case "folder-in-use":
      return msg`${{ account: detail }} already uses this folder. Choose another name.`;
    case "folder-inside-account":
      return msg`This folder and the one of ${{ account: detail }} overlap. Choose another folder.`;
    case "not-a-folder":
      return msg`${{ path: detail }} is a file. Choose another folder.`;
    case "other-files":
      return msg`${{ path: detail }} holds other files and no Claude account. Choose another folder.`;
    case "parent-missing":
      return msg`The folder ${{ path: detail }} does not exist on that machine.`;
    case "unknown-account":
      return msg("This account or group is gone. The page now shows what is there.");
    case "claude-only":
      return msg("Only Claude accounts can be added here. Add others in Providers.");
    case "first-unused":
      return msg`${{ account: detail }} has no folder yet. Sign in to it first, then add another account.`;
    case "windows":
      return msg("Shared Claude folders need macOS or Linux. Add the account in Providers.");
    case "failed":
      return msg`Nothing was lost, and you can try again. The machine said: ${{ detail }}`;
  }
}

export interface AccountQuestion {
  readonly title: Text;
  readonly message: Text;
  readonly confirm: Text;
}

/** What a person confirms before an action of a row, or undefined when it needs no question. */
export function accountQuestion(
  actionId: string,
  { name }: { readonly name: string },
  machine: string,
): AccountQuestion | undefined {
  switch (actionId) {
    case "share":
      return {
        title: msg`Share the files of its group with ${{ name }} on ${{ machine }}?`,
        message: msg(
          'A thread that runs on it right now stops. Files of its own stay beside the shared ones, with ".before-t3" in their name.',
        ),
        confirm: ACCOUNTS_COPY.shareAgain,
      };
    case "sign-out":
      return {
        title: msg`Sign out of ${{ name }} on ${{ machine }}?`,
        message: msg("This stops running threads that share this sign-in. Thread history is kept."),
        confirm: msg("Sign out"),
      };
    case "remove":
      return {
        title: msg`Remove ${{ name }} from T3 Code on ${{ machine }}?`,
        message: msg("Its folder, its sign-in and its conversations stay on that machine."),
        confirm: msg({ context: "verb, removes an account" })`Remove`,
      };
    default:
      return undefined;
  }
}
