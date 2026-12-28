import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { olderSettledThreads, threadFamilies } from "./threads";

/** 25 threads each. The server is asked only until its list ends. */
const MAX_PAGES = 200;

/**
 * Fork: holds every settled thread of these machines, also the older ones that the sidebar loads in
 * parts. `isComplete` is false when a machine did not answer. Call `release` when done with them.
 */
export async function loadAllSettledThreads(environmentIds: ReadonlyArray<EnvironmentId>) {
  const loads = environmentIds.map((environmentId) => {
    const scope = { environmentId, projectIds: null };
    const pages = olderSettledThreads.pagesAtom(scope, MAX_PAGES);
    const release = threadFamilies.mountRows(
      appAtomRegistry,
      environmentId,
      olderSettledThreads.rowsKey(scope, MAX_PAGES),
      olderSettledThreads.pageRowsAtom(scope, MAX_PAGES),
    );
    const isLoaded = new Promise<boolean>((resolve) => {
      let stop = () => {};
      const check = () => {
        const { status, frontier } = appAtomRegistry.get(pages);
        if (status === "pending") return false;
        stop();
        resolve(status === "ready" && frontier === null);
        return true;
      };
      stop = appAtomRegistry.subscribe(pages, check);
      if (check()) stop();
    });
    return { release, isLoaded };
  });
  const results = await Promise.all(loads.map(({ isLoaded }) => isLoaded));
  return {
    isComplete: results.every(Boolean),
    release: () => {
      for (const { release } of loads) release();
    },
  };
}
