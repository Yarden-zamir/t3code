import { pickerConfig, runningAccount } from "@t3tools/client-runtime/fork/accountPicker";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { isDisabledChoice } from "@t3tools/shared/forkAccountOption";
import { msg } from "gt-i18n";

import { showAlert } from "../../ui/uikit.ts";
import { currentFormattingLocale, m } from "../../i18n/messages.ts";

/**
 * Fork: a config whose providers show each group of accounts as one, for a model picker. The menus
 * of this app show no second line, so a choice names its state.
 */
export const accountPickerConfig = (
  config: ServerConfig | null,
  projectId: ProjectId | null,
  thread?: Parameters<typeof runningAccount>[0],
): ServerConfig | null =>
  pickerConfig(config, {
    projectId,
    running: runningAccount(thread),
    resolve: m,
    locale: currentFormattingLocale(),
    inline: true,
  });

/** The native menu cannot disable a row, so a tap on a disabled account says why nothing changed. */
export function refusesChoice(
  option: ProviderOptionDescriptor | undefined,
  value: string | boolean,
): boolean {
  const choice =
    option?.type === "select" ? option.options.find(({ id }) => id === value) : undefined;
  if (choice === undefined || !isDisabledChoice(choice)) return false;
  void showAlert(m(msg("Choose another account")), choice.label);
  return true;
}
