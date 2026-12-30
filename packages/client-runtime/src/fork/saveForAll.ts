/** Fork: what the apps say when a save with "All environments" did not reach kitshn (MM-411). */
import type { SaveForAllResult, SharedSave } from "@t3tools/contracts/forkSaveForAll";
import { type M, msg } from "gt-i18n";

/** A setting key as words, such as "Branch name prefix". */
const settingName = (key: string) => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const sharedKeys = ({ values }: SharedSave) => [
  ...Object.keys(values.server),
  ...Object.keys(values.client),
];

/** Null when the user has nothing to know. `older` is a server that cannot share. */
export function notSharedNotice(
  keys: ReadonlyArray<string>,
  status: SaveForAllResult["status"] | "older",
  m: M,
) {
  if (status === "published" || status === "notOnKitshn") return null;
  return {
    title: m(msg`Not shared: ${{ settings: keys.map(settingName).join(", ") }}`),
    description:
      status === "failed"
        ? m(msg("It is saved, but kitshn did not take it for your other machines."))
        : status === "refused"
          ? m(msg("Another machine changed it meanwhile, and that value stays."))
          : m(
              msg("It is saved on the connected machines. Update T3 Code on this server to share."),
            ),
    tryAgain: status === "failed" ? m(msg("Try again")) : null,
  };
}
