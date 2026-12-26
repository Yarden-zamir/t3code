import { accountMenu } from "@t3tools/client-runtime/fork/accountRow";
import { useMessages } from "gt-react-native";

import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import type { ModelOption } from "../../lib/modelOptions";

/** Fork: the menu "Account" of the model picker, or undefined outside a group. */
export function useAccountMenu(
  input: Omit<Parameters<typeof accountMenu<ModelOption>>[0], "now" | "locale" | "resolve">,
  onPick: (option: ModelOption) => void,
) {
  const locale = useFormattingLocale();
  return accountMenu({ ...input, now: useNowMinuteMs(), locale, resolve: useMessages() }, onPick);
}
