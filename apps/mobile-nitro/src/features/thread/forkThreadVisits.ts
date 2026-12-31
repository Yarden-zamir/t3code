import { useAtomMount, useAtomSet } from "@effect/atom-react";
import { createWakeAwareVisitShell } from "@t3tools/client-runtime/fork/wakeAwareVisitShell";
import { appThreadOpens } from "@t3tools/client-runtime/state/thread-search";
import { createThreadVisitTracker } from "@t3tools/client-runtime/state/thread-visits";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isNativeSheetOpen, onNativeSheetChange } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { useContext, useEffect, useState, useSyncExternalStore } from "react";

import { useIsFocused } from "../../lib/screenState.ts";
import {
  InspectorColumnSupportedContext,
  useOptionalSplitView,
  useSplitRole,
} from "../../navigation/splitView.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { environmentCatalog } from "../../state/environmentCatalog.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";

const visitShellAtom = createWakeAwareVisitShell(
  environmentThreadShells.threadShellAtom,
  environmentCatalog.sessionGenerationAtom,
);

/** One per screen, like the one per window on web: each screen is seen or covered on its own. */
function makeScreenVisits() {
  const viewingAtom = Atom.make(false).pipe(Atom.withLabel("nitro:thread-viewed"));
  const trackerAtom = createThreadVisitTracker({
    threadOpens: appThreadOpens,
    threadShellAtom: visitShellAtom,
    sessionGenerationAtom: environmentCatalog.sessionGenerationAtom,
    visit: threadEnvironment.visit,
    viewingAtom,
  });
  return { viewingAtom, trackerAtom };
}

// iOS is `inactive` under the app switcher and the lock screen, before it is in the background.
const isAppActive = () => currentAppState() === "active";

/** Files, Git or the terminal in a bottom sheet hide the newest messages; as a column they do not. */
function useCoveredByInspectorSheet() {
  const split = useOptionalSplitView();
  const role = useSplitRole();
  const opensAsColumn = useContext(InspectorColumnSupportedContext);
  return role === "detail" && !opensAsColumn && split?.isInspectorVisible === true;
}

/**
 * Fork: while the user sees the chat, what arrives in it counts as read on every device. It does
 * not behind another screen or sheet, in the background or on a locked phone; coming back catches up.
 */
export function useForkThreadVisits(threadRef: ScopedThreadRef) {
  const [{ viewingAtom, trackerAtom }] = useState(makeScreenVisits);
  const focused = useIsFocused();
  const active = useSyncExternalStore(onAppStateChange, isAppActive);
  const sheetOpen = useSyncExternalStore(onNativeSheetChange, isNativeSheetOpen);
  const inspectorCovers = useCoveredByInspectorSheet();
  const viewing = active && focused && !sheetOpen && !inspectorCovers;
  const setViewing = useAtomSet(viewingAtom);
  useAtomMount(trackerAtom(threadRef));
  useEffect(() => setViewing(viewing), [setViewing, viewing]);
}
