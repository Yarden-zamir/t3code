import { useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { accountRow } from "@t3tools/client-runtime/fork/accountRow";
import { resetTimeText } from "@t3tools/client-runtime/fork/instanceRolloverNotice";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { useSyncExternalStore } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import {
  environmentProjects,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { alert } from "../../ui/uikit.ts";

const NONE = Atom.make(null);
const { subscribe, getSnapshot } = minuteTick;

/** Fork: the menu "Account" of the model picker, or undefined where the group needs none. */
export function useAccountMenu(
  ref: ScopedThreadRef | null,
  { projectId, selection }: Pick<Parameters<typeof accountRow>[0], "projectId" | "selection">,
) {
  const locale = useFormattingLocale();
  const now = Date.parse(`${useSyncExternalStore(subscribe, getSnapshot, getSnapshot)}:00Z`);
  const project = useAtomValue(
    ref && projectId
      ? environmentProjects.projectAtom({ environmentId: ref.environmentId, projectId })
      : NONE,
  );
  const row = accountRow({
    config: useAtomValue(serverEnvironment.configValueAtom(ref?.environmentId ?? null)),
    projectId,
    cwd: project?.workspaceRoot ?? null,
    selection,
    thread: useAtomValue(ref ? environmentThreadShells.threadShellAtom(ref) : NONE),
    now,
    timeOf: (iso) => resetTimeText(iso, now, locale),
    resolve: useMessages(),
    move: (target) =>
      runAtomCommand(appAtomRegistry, threadEnvironment.moveToAccount, target, {
        reportFailure: false,
      }),
    onFailure: alert,
  });
  if (ref === null || row === undefined) return undefined;
  const { label, value, note, accounts } = row;
  return {
    label,
    value,
    // The native menu has no second line, so an account names its state.
    items: [
      ...accounts.map(({ id, name, status, isOwn }) => ({
        id,
        title: `${name} (${status})`,
        on: isOwn,
      })),
      { id: "settings", title: row.settings, on: false },
    ],
    onSelect: (picked: string) => {
      const account = accounts.find(({ id }) => id === picked);
      // It cannot disable an item either, so a tap on such an account says why.
      if (account) return account.onMove ? account.onMove() : alert(account.name, note);
      new T3UIKit().dismissSheet();
      openAppLink({ kind: "settings", screen: { name: "Providers" } });
    },
  };
}
