import { joinUnstoredAttachments, startComposerDraftSync } from "./forkComposerDraftSync";
import { installContextMenuKeybindings } from "./keybindingsMenu";
import { installObjectMenus } from "./objectMenu";
import type { AppRouter } from "./router";

/** Fork: what starts with the app and needs no React. `appInit.tsx` holds the one hook. */
export function startForkAppServices(router: AppRouter): void {
  joinUnstoredAttachments();
  startComposerDraftSync();
  installObjectMenus();
  installContextMenuKeybindings((command) => {
    void router.navigate({ to: "/settings/keybindings", search: { command, add: true } });
  });
}
