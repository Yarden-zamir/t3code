import { minuteTick } from "@t3tools/client-runtime/clock";
import { accountMenu } from "@t3tools/client-runtime/fork/accounts";
import { useSyncExternalStore } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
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
    items: choices.map(({ id, disabled, ...choice }) => {
      return {
        id,
        disabled,
        title: choice.label,
        subtitle: choice.description,
        on: choice.selected,
      };
    }),
    // The menu can still be open when an account is removed.
    onSelect: (id: string) => choices.find((choice) => choice.id === id)?.onPress(),
  };
}
