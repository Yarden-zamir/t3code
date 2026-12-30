import type { AnyRouter } from "@tanstack/react-router";

import { readPullRequestListPreferences } from "../pullRequestListPreferences";
import { type GuideRunWatch, useGuideRunStore } from "./guideRunStore";

const GUIDE_HASH = "guide=";

/** Fork: the address of a review guide, for a window that did not watch its run. */
export function guideAddress(router: AnyRouter, runKey: string, watch: GuideRunWatch): string {
  const { repository, number, projectId, host } = watch.reference;
  return router.buildLocation({
    to: "/pull-requests",
    search: {
      ...readPullRequestListPreferences(),
      repository,
      number,
      selectedProjectId: projectId,
      selectedEnvironmentId: watch.environmentId,
      ...(host === undefined ? {} : { selectedHost: host }),
    },
    // The open tab of the detail panel is not part of the search.
    hash: `${GUIDE_HASH}${encodeURIComponent(runKey)}`,
  }).href;
}

/** Shows the guide tab that the fragment of an address names. */
export function openGuideOf(url: string): void {
  const { hash } = new URL(url, window.location.origin);
  if (!hash.startsWith(`#${GUIDE_HASH}`)) return;
  const runKey = decodeURIComponent(hash.slice(GUIDE_HASH.length + 1));
  useGuideRunStore.getState().showPageDetailTab(runKey, "guide");
}
