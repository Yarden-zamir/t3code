import { useAtomValue } from "@effect/atom-react";
import { getMessages, msg, T, useGT, useMessages } from "gt-react";
import { KeyRoundIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  type SavedConnectionsState,
  savedConnectionsAtom,
  startNewSavedConnections,
} from "../connection/forkSavedConnections";
import { requestConfirmDialog } from "../confirmDialog";
import { mayLoseUnsavedContent, reloadWindow } from "../reloadWindow";
import { ForkSidebarPinsItem } from "./chat/ForkMessagePins";
import { ForkSettingsSlot } from "./settings/ForkSettingsSlot";
import { SettingsRow, SettingsSection } from "./settings/settingsLayout";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "./ui/popover";
import { SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar";
import { toastManager } from "./ui/toast";

const NOTICES: Record<
  Exclude<SavedConnectionsState, "ready" | "loading">,
  { readonly title: string; readonly text: string }
> = {
  waiting: {
    title: msg("Waiting for the Mac keychain"),
    text: msg(
      "Enter your Mac password in the window of macOS and choose Always Allow. The chats of your other machines appear after that. This Mac works meanwhile.",
    ),
  },
  unavailable: {
    title: msg("No access to the Mac keychain"),
    text: msg(
      "Connections to other machines are not loaded. They are still saved. To ask again, T3 Code has to restart, which stops running work on this Mac.",
    ),
  },
  unreadable: {
    title: msg("Could not read the saved connections"),
    text: msg(
      "Connections to other machines are not loaded, because their file is damaged or cannot be read. T3 Code leaves the file as it is.",
    ),
  },
  loaded: {
    title: msg("The saved connections are ready"),
    text: msg("Reload the window to use the connections to other machines."),
  },
};

async function restartForKeychain() {
  if (await mayLoseUnsavedContent())
    await window.desktopBridge?.recoverSavedConnections?.("restart");
}

async function startNewList() {
  const m = await getMessages();
  const confirmed = await requestConfirmDialog(
    `${m(msg("Start a new list of connections?"))}\n${m(msg("You have to connect your other machines again. T3 Code keeps a copy of the unreadable file."))}`,
    { variant: "destructive" },
  );
  const bridge = window.desktopBridge;
  if (confirmed !== true || bridge === undefined) return;
  if (await startNewSavedConnections(bridge).catch(() => false)) return reloadWindow();
  toastManager.add({ type: "error", title: m(msg("Could not start a new list of connections")) });
}

function NoticeAction({ state }: { readonly state: SavedConnectionsState }) {
  if (state === "unavailable") {
    return (
      <Button size="xs" variant="outline" onClick={() => void restartForKeychain()}>
        <T>Restart and try again</T>
      </Button>
    );
  }
  if (state === "unreadable") {
    return (
      <Button size="xs" variant="outline" onClick={() => void startNewList()}>
        <T>Start a new list</T>
      </Button>
    );
  }
  return state === "loaded" ? (
    <Button size="xs" variant="outline" onClick={() => void reloadWindow()}>
      <T>Reload</T>
    </Button>
  ) : null;
}

function useNoticeState() {
  const state = useAtomValue(savedConnectionsAtom);
  return state === "ready" || state === "loading" ? null : state;
}

/** In place of a thread whose machine this app does not know, or only does not know yet. */
export function LateMachineNotice({ fallback }: { readonly fallback: ReactNode }) {
  const m = useMessages();
  const state = useNoticeState();
  if (state === null) return fallback;
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>{m(NOTICES[state].title)}</EmptyTitle>
        <EmptyDescription>{m(NOTICES[state].text)}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <NoticeAction state={state} />
      </EmptyContent>
    </Empty>
  );
}

/** The fork items in the sidebar footer. */
export function ForkSidebarItems() {
  const m = useMessages();
  const state = useNoticeState();
  return (
    <>
      <ForkSidebarPinsItem />
      {state === null ? null : (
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
  const state = useNoticeState();
  return (
    <>
      {state === null ? null : (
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
