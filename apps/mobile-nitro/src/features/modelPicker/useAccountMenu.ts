import { minuteTick } from "@t3tools/client-runtime/clock";
import { accountMenu } from "@t3tools/client-runtime/fork/accountRow";
import { useSyncExternalStore } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { alert } from "../../ui/uikit.ts";
import type { ModelOption } from "./modelOptions.ts";

const { subscribe, getSnapshot } = minuteTick;

/** Fork: the menu "Account" of the model picker, or undefined outside a group. */
export function useAccountMenu(
  input: Omit<Parameters<typeof accountMenu<ModelOption>>[0], "now" | "locale" | "resolve">,
  onPick: (option: ModelOption) => void,
) {
  const locale = useFormattingLocale();
  const now = Date.parse(`${useSyncExternalStore(subscribe, getSnapshot, getSnapshot)}:00Z`);
  const menu = accountMenu({ ...input, now, locale, resolve: useMessages() }, onPick);
  if (menu === undefined) return undefined;
  const { label, value, choices } = menu;
  return {
    label,
    value,
    // The native menu has no second line, so an account names its state.
    items: choices.map((choice) => ({
      id: choice.id,
      title: `${choice.label} (${choice.description})`,
      on: choice.selected,
    })),
    onSelect: (id: string) => {
      const choice = choices.find((candidate) => candidate.id === id)!;
      // It cannot disable an item either, so a tap on one says why.
      if (choice.disabled) alert(choice.label, choice.description);
      else choice.onPress();
    },
  };
}
