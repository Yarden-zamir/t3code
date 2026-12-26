import { pickerConfig, runningAccount } from "@t3tools/client-runtime/fork/accountPicker";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { useMessages } from "gt-react-native";

import { useFormattingLocale } from "../i18n/formattingLocale";

/** What says whether a thread started, which a draft and a thread without a message did not. */
export type PickerThread = Parameters<typeof runningAccount>[0];

/** Fork: a config whose providers show each group of accounts as one, for a model picker. */
export function useAccountPickerConfig<Config extends ServerConfig | null | undefined>(
  config: Config,
  { projectId, thread }: { readonly projectId: ProjectId | null; readonly thread?: PickerThread },
): Config {
  const resolve = useMessages();
  const locale = useFormattingLocale();
  return pickerConfig(config, { projectId, running: runningAccount(thread), resolve, locale });
}
