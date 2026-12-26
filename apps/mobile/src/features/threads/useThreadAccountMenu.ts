import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { accountRow } from "@t3tools/client-runtime/fork/accountRow";
import { resetTimeText } from "@t3tools/client-runtime/fork/instanceRolloverNotice";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { pushSettingsPage } from "../settings/settings-navigation";

type RowInput = Parameters<typeof accountRow>[0];
export type AccountMenuThread = RowInput["thread"];

/** Fork: the menu "Account" of the thread settings, or undefined where the group needs none. */
export function useThreadAccountMenu(
  props: Pick<RowInput, "projectId" | "cwd"> & {
    readonly environmentId: EnvironmentId | null;
    readonly selectedModel: ModelSelection | null;
    readonly thread?: AccountMenuThread;
  },
) {
  const locale = useFormattingLocale();
  const navigation = useNavigation();
  const now = useNowMinuteMs();
  const row = accountRow({
    config: useAtomValue(serverEnvironment.configValueAtom(props.environmentId)),
    projectId: props.projectId,
    cwd: props.cwd,
    selection: props.selectedModel,
    thread: props.thread,
    now,
    timeOf: (iso) => resetTimeText(iso, now, locale),
    resolve: useMessages(),
    move: useAtomCommand(threadEnvironment.moveToAccount, { reportFailure: false }),
    onFailure: Dialog.alert,
  });
  if (row === undefined) return undefined;
  const settings = {
    id: "account-settings",
    label: row.settings,
    description: row.note,
    selected: false,
    onPress: () => pushSettingsPage(navigation, "SettingsProviderAccounts"),
  };
  const accounts = row.accounts.map(({ id, name, status, isOwn, onMove }) => ({
    id,
    label: name,
    description: status,
    selected: isOwn,
    disabled: !onMove,
    onPress: () => onMove?.(),
  }));
  return { label: row.label, value: row.value, choices: [...accounts, settings] };
}
