import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { environmentServerConfigsAtom } from "../../state/server";

/**
 * Fork: `mobileComposerCamera` is on when a connected server has it on. The machine map syncs
 * it to every server, so they normally agree.
 */
const composerCameraAtom = Atom.make((get) =>
  [...get(environmentServerConfigsAtom).values()].some(
    (config) => config.settings.mobileComposerCamera,
  ),
).pipe(Atom.withLabel("mobile:fork-composer-camera"));

export function useComposerCameraEnabled(): boolean {
  return useAtomValue(composerCameraAtom);
}
