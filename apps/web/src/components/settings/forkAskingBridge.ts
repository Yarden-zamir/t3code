import type { DesktopBridge } from "@t3tools/contracts/ipc";

import { mayLoseUnsavedContent } from "../../reloadWindow";

const asking = new WeakMap<DesktopBridge, DesktopBridge>();

/**
 * Fork: the desktop bridge, whose network settings restart the app only after a yes when something
 * is not saved. After a no they answer with the state that stays.
 */
export function readAskingBridge(): DesktopBridge | undefined {
  const bridge = window.desktopBridge;
  if (bridge === undefined) return undefined;
  const known = asking.get(bridge);
  if (known) return known;
  const wrapped: DesktopBridge = {
    ...bridge,
    setServerExposureMode: async (mode) =>
      (await mayLoseUnsavedContent())
        ? bridge.setServerExposureMode(mode)
        : bridge.getServerExposureState(),
    setTailscaleServeEnabled: async (input) =>
      (await mayLoseUnsavedContent())
        ? bridge.setTailscaleServeEnabled(input)
        : bridge.getServerExposureState(),
  };
  asking.set(bridge, wrapped);
  return wrapped;
}
