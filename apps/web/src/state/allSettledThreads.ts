import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { olderSettledThreads, threadFamilies } from "./threads";

/** 25 threads each. The number doubles until the list of the machine ends. */
const FIRST_PAGES = 40;
/** A machine that went away can leave a read without an answer. */
const TIMEOUT_MS = 60_000;

/** Holds the older settled threads of one machine until `release`, or null when it did not answer. */
async function loadMachine(environmentId: EnvironmentId, until: Promise<"timeout">) {
  const scope = { environmentId, projectIds: null };
  let release = () => {};
  for (let count = FIRST_PAGES; ; count *= 2) {
    const pages = olderSettledThreads.pagesAtom(scope, count);
    const releaseSmaller = release;
    // The pages before are read once, so more of them ask only for the new ones.
    release = threadFamilies.mountRows(
      appAtomRegistry,
      environmentId,
      olderSettledThreads.rowsKey(scope, count),
      olderSettledThreads.pageRowsAtom(scope, count),
    );
    releaseSmaller();
    let unsubscribe = () => {};
    const settled = new Promise<void>((resolve) => {
      const check = () => {
        if (appAtomRegistry.get(pages).status !== "pending") resolve();
      };
      unsubscribe = appAtomRegistry.subscribe(pages, check);
      check();
    });
    const result = await Promise.race([settled, until]);
    unsubscribe();
    const { status, frontier } = appAtomRegistry.get(pages);
    if (result === "timeout" || status !== "ready") {
      release();
      return null;
    }
    if (frontier === null) return release;
  }
}

/**
 * Fork: holds every settled thread of these machines, also the older ones that the sidebar loads in
 * parts. `isComplete` is false when a machine did not answer. Call `release` when done with them.
 */
export async function loadAllSettledThreads(environmentIds: ReadonlyArray<EnvironmentId>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const until = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), TIMEOUT_MS);
  });
  const releases = await Promise.all(environmentIds.map((id) => loadMachine(id, until)));
  clearTimeout(timer);
  return {
    isComplete: releases.every((release) => release !== null),
    release: () => {
      for (const release of releases) release?.();
    },
  };
}
