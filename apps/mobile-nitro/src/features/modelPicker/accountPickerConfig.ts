import { pickerConfig, runningAccount } from "@t3tools/client-runtime/fork/accountPicker";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";

import { currentFormattingLocale, m } from "../../i18n/messages.ts";

/**
 * Fork: a config whose providers show each group of accounts as one, for a model picker. The menus
 * of this app show no second line, so a choice names its state.
 */
export const accountPickerConfig = (
  config: ServerConfig | null,
  projectId: ProjectId | null,
  thread: Parameters<typeof runningAccount>[0],
): ServerConfig | null =>
  pickerConfig(config, {
    projectId,
    running: runningAccount(thread),
    resolve: m,
    locale: currentFormattingLocale(),
    inline: true,
  });
