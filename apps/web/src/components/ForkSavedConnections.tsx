import { useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { KeyRoundIcon } from "lucide-react";

import {
  type SavedConnectionsState,
  savedConnectionsAtom,
} from "../connection/forkSavedConnections";
import { ForkSidebarPinsItem } from "./chat/ForkMessagePins";
import { ForkSettingsSlot } from "./settings/ForkSettingsSlot";
import { SettingsRow, SettingsSection } from "./settings/settingsLayout";
import { Button } from "./ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "./ui/popover";
import { SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar";

const NOTICES: Record<
  Exclude<SavedConnectionsState, "ready">,
  { readonly title: string; readonly text: string }
> = {
  waiting: {
    title: msg("Waiting for the Mac keychain"),
    text: msg(
      "Enter your Mac password in the window of macOS and choose Always Allow. After that, a reload brings the connections to other machines. This Mac works meanwhile.",
    ),
  },
  unavailable: {
    title: msg("No access to the Mac keychain"),
    text: msg(
      "Connections to other machines are not loaded. They are still saved. To ask again, T3 Code has to restart, which stops running work on this Mac.",
    ),
  },
  loaded: {
    title: msg("The saved connections are ready"),
    text: msg("Reload the window to use the connections to other machines."),
  },
};

function NoticeAction({ state }: { readonly state: SavedConnectionsState }) {
  if (state === "unavailable") {
    return (
      <Button
        size="xs"
        variant="outline"
        onClick={() => void window.desktopBridge?.retrySavedConnections?.()}
      >
        <T>Restart and try again</T>
      </Button>
    );
  }
  return state === "loaded" ? (
    <Button size="xs" variant="outline" onClick={() => window.location.reload()}>
      <T>Reload</T>
    </Button>
  ) : null;
}

/** The fork items in the sidebar footer. */
export function ForkSidebarItems() {
  const m = useMessages();
  const state = useAtomValue(savedConnectionsAtom);
  return (
    <>
      <ForkSidebarPinsItem />
      {state === "ready" ? null : (
        <SidebarMenuItem className="shrink-0">
          <Popover>
            <PopoverTrigger
              render={<SidebarMenuButton size="icon" aria-label={m(NOTICES[state].title)} />}
            >
              <span className="inline-flex text-warning-foreground">
                <KeyRoundIcon className="size-4" />
              </span>
            </PopoverTrigger>
            <PopoverPopup side="top" align="start" padding="compact" width="md">
              <PopoverTitle>{m(NOTICES[state].title)}</PopoverTitle>
              <p className="my-2 text-xs text-muted-foreground">{m(NOTICES[state].text)}</p>
              <NoticeAction state={state} />
            </PopoverPopup>
          </Popover>
        </SidebarMenuItem>
      )}
    </>
  );
}

/** The fork part of Settings > Connections below the list of environments. */
export function ForkConnectionNotices() {
  const gt = useGT();
  const m = useMessages();
  const state = useAtomValue(savedConnectionsAtom);
  return (
    <>
      {state === "ready" ? null : (
        <SettingsSection title={gt`Saved connections`}>
          <SettingsRow
            title={m(NOTICES[state].title)}
            description={m(NOTICES[state].text)}
            control={<NoticeAction state={state} />}
          />
        </SettingsSection>
      )}
      <ForkSettingsSlot place="connections-warnings" />
    </>
  );
}
