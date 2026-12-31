import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  knownSlotLayout,
  MOBILE_THREAD_CARD_ELEMENTS,
  type MobileThreadCardLayout,
  type ThreadCardLayouts,
} from "@t3tools/contracts/slotLayout";
import * as Atom from "effect/reactivity/Atom";

import { environmentServerConfigsAtom } from "../../state/threadList.ts";

type StoredLayout = NonNullable<ThreadCardLayouts["mobile"]>;

// One result per stored layout, so rows re-render only when the layout changes.
const knownLayouts = new WeakMap<StoredLayout, MobileThreadCardLayout>();

/** The layout without the elements that a newer server has and this app does not know. */
function knownLayout(stored: StoredLayout | null): MobileThreadCardLayout | null {
  if (stored === null) return null;
  let layout = knownLayouts.get(stored);
  if (layout === undefined) {
    layout = knownSlotLayout(stored, MOBILE_THREAD_CARD_ELEMENTS);
    knownLayouts.set(stored, layout);
  }
  return layout;
}

const anyThreadCardLayoutAtom = Atom.make((get) => {
  for (const { settings } of get(environmentServerConfigsAtom).values()) {
    const layout = knownLayout(settings.threadCardLayouts.mobile);
    if (layout !== null) return layout;
  }
  return null;
}).pipe(Atom.withLabel("nitro:fork-any-thread-card-layout"));

const threadCardLayoutAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const config = get(environmentServerConfigsAtom).get(environmentId);
    // The samples in Settings are on no machine.
    return config === undefined
      ? get(anyThreadCardLayoutAtom)
      : knownLayout(config.settings.threadCardLayouts.mobile);
  }).pipe(Atom.withLabel(`nitro:fork-thread-card-layout:${environmentId}`)),
);

/**
 * Fork: the thread card layout of the machine of a thread (`threadCardLayouts.mobile`), or null
 * for the card of the app with the user's own Thread rows settings.
 */
export function useThreadCardLayout(environmentId: EnvironmentId): MobileThreadCardLayout | null {
  return useAtomValue(threadCardLayoutAtom(environmentId));
}

/** The layout of the first machine that has one. Machines normally share it. */
export function useAnyThreadCardLayout(): MobileThreadCardLayout | null {
  return useAtomValue(anyThreadCardLayoutAtom);
}
