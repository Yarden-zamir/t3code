/*
 * Fork: something that opens a screen late, such as a link that waits for a machine, may do so only
 * while the owner stayed where they were and started nothing newer.
 */

interface ShownTabs {
  readonly index?: number | undefined;
  readonly routes: ReadonlyArray<{
    readonly name: string;
    readonly state?:
      | { readonly routes: ReadonlyArray<{ readonly name: string; readonly key?: string }> }
      | undefined;
  }>;
}

let shown: string | null = null;
let moves = 0;
let attempts = 0;

/** Counts each time the app shows another screen. A tab that only mounts its list is no move. */
export function noteShownScreen(tabs: ShownTabs | undefined): void {
  const tab = tabs?.routes[tabs.index ?? 0];
  if (tab === undefined) return;
  const above = (tab.state?.routes ?? []).slice(1).map((route) => route.key ?? route.name);
  const now = JSON.stringify([tab.name, ...above]);
  if (shown !== null && now !== shown) moves += 1;
  shown = now;
}

/** Starts an attempt to open something. The result tells whether it is still wanted. */
export function startAttempt(): () => boolean {
  const attempt = ++attempts;
  const from = moves;
  return () => attempt === attempts && from === moves;
}
