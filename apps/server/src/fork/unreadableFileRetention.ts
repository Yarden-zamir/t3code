import type { ServerSettings } from "@t3tools/contracts/settings";

/**
 * Fork: history retention deletes stored output, so it waits while settings.json does not decode,
 * even under a managed policy that locks an age: the file may hold the owner's choice to keep it.
 */
export function withoutUnreadableFileRetention(
  settings: ServerSettings,
  unreadable: boolean,
): ServerSettings {
  return unreadable
    ? { ...settings, toolOutputTruncateAfterDays: null, toolOutputClearAfterDays: null }
    : settings;
}
