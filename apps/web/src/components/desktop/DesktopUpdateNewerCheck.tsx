import type { DesktopBridge } from "@t3tools/contracts/ipc";

import { mayLoseUnsavedContent } from "../../reloadWindow";
import {
  getDesktopUpdateActionError,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";

type ReportUpdateError = (title: string, description: string) => void;

const toastUpdateError: ReportUpdateError = (title, description) => {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
};

/**
 * Fork: the last step before an install that a person started. The update restarts the app, so it
 * asks while something is not saved. Null without a yes, and after a reported error.
 */
export async function prepareClickedUpdateInstall(
  ...input: Parameters<typeof prepareNewestUpdateInstall>
): Promise<string | null> {
  const version = await prepareNewestUpdateInstall(...input);
  return version !== null && (await mayLoseUnsavedContent()) ? version : null;
}

/**
 * Fork update policy: an install takes the newest release. Call right before
 * `bridge.installUpdate()`. When a release is newer than `expectedVersion`, it downloads that one.
 * It returns the version to install, or null after a reported error.
 */
export async function prepareNewestUpdateInstall(
  bridge: DesktopBridge,
  expectedVersion: string,
  { reportError = toastUpdateError }: { readonly reportError?: ReportUpdateError } = {},
): Promise<string | null> {
  try {
    const { newerVersion } = await bridge.checkBeforeUpdateInstall();
    if (newerVersion === null) return expectedVersion;
    // The check before the install kept the download in the state. This check switches the
    // state to the newest release, so the download below gets that one.
    const checked = await bridge.checkForUpdate();
    if (resolveDesktopUpdateButtonAction(checked.state) !== "download") {
      return checked.state.downloadedVersion ?? expectedVersion;
    }
    const download = await bridge.downloadUpdate();
    if (download.completed && download.state.downloadedVersion !== null) {
      return download.state.downloadedVersion;
    }
    reportError(
      "Could not download the newer update",
      getDesktopUpdateActionError(download) ?? "The download did not finish.",
    );
    return null;
  } catch (error) {
    reportError(
      "Could not check for a newer update",
      error instanceof Error ? error.message : "An unexpected error occurred.",
    );
    return null;
  }
}
