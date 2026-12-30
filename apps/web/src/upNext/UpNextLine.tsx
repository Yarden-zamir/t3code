import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { UpNextThread } from "@t3tools/client-runtime/fork/upNext";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, ChevronDownIcon, ClockIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { Group } from "../components/ui/group";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { Kbd } from "../components/ui/kbd";
import { toastManager } from "../components/ui/toast";
import { requestCustomSnooze } from "../components/customSnoozeDialogStore";
import { isTrailingDoubleClick } from "../components/Sidebar.logic";
import { pickSnoozePreset, resolveSnoozePresets } from "../components/Sidebar.snooze";
import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { useThreadActions } from "../hooks/useThreadActions";
import { snoozeAndAdvance } from "../settleAndAdvance";
import { useOwnerWindow } from "../lib/ownerWindow";
import { cn } from "../lib/utils";
import { useEnvironmentScopeDenied } from "../state/session";
import { minuteIso, UpNextStatusIcon, useNextKeyLabel } from "./upNextParts";
import {
  currentUpNextStop,
  goOn,
  type UpNextOpenThread,
  type UpNextSnapshot,
  upNextThread,
  useUpNextStore,
} from "./upNextStore";

/** The snooze times of T3. They are fixed while the menu is open, so a pick means what it showed. */
function SnoozeItems({ thread }: { readonly thread: UpNextThread }) {
  const m = useMessages();
  const { snoozeThread } = useThreadActions();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { environmentId } = thread;
  const [presets] = useState(() =>
    resolveSnoozePresets(new Date(), timestampFormat, environmentId, m),
  );
  const snooze = async (choice: { readonly snoozedUntil: string } | null | undefined) => {
    const ref = scopeThreadRef(environmentId, thread.id);
    // The sidebar snoozes and goes on, unless the user opened another thread meanwhile.
    if (!choice || snoozeAndAdvance(ref, choice)) return;
    const result = await snoozeThread(ref, choice.snoozedUntil);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: m(msg("Could not snooze thread")) });
    }
  };
  return (
    <>
      {presets.map((preset) => (
        <MenuItem
          key={preset.id}
          onClick={() =>
            void snooze(pickSnoozePreset(presets, preset.id, timestampFormat, environmentId, m))
          }
        >
          {preset.label}
          <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
        </MenuItem>
      ))}
      <MenuItem onClick={async () => void snooze(await requestCustomSnooze())}>
        <T>Custom…</T>
      </MenuItem>
    </>
  );
}

/** "Later": goes on with a click, or snoozes with a time from the arrow. */
function LaterButton({ open }: { readonly open: UpNextOpenThread }) {
  const gt = useGT();
  const later = () => goOn({ kind: "later", key: open.key });
  const now = minuteIso(useNowMinute());
  const isDenied = useEnvironmentScopeDenied(
    open.thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  if (isDenied) return null;
  // The list of threads can miss a request that the chat already shows.
  const mayWait = open.waitsFor === null || open.waitsFor === "input" || open.waitsFor === "action";
  return (
    <Group>
      <Button
        size="xs"
        variant="outline"
        // The next thread can be under the pointer for the second click of a double click.
        onClick={(event) => isTrailingDoubleClick(event.detail) || later()}
      >
        <ClockIcon />
        <T>Later</T>
      </Button>
      {mayWait && canSnooze(open.thread, { now }) ? (
        <Menu>
          <MenuTrigger
            render={<Button size="icon-xs" variant="outline" />}
            aria-label={gt`Choose when`}
          >
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="start" side="top">
            <MenuItem onClick={later}>
              <T>Next round</T>
            </MenuItem>
            <MenuSeparator />
            <SnoozeItems thread={open.thread} />
          </MenuPopup>
        </Menu>
      ) : null}
    </Group>
  );
}

function StopText({ snapshot }: { readonly snapshot: UpNextSnapshot }) {
  const gt = useGT();
  const nextKey = useNextKeyLabel();
  const stop = useUpNextStore(currentUpNextStop);
  const { workingCount, tabNames } = snapshot;
  const isWaiting = snapshot.open !== null && snapshot.open.waitsFor !== null;
  const key = nextKey ?? gt`The next key`;
  if (stop === null) {
    if (isWaiting) return gt`This is the last thread`;
    return workingCount > 0 ? gt`Caught up · ${{ workingCount }} working` : gt`Caught up`;
  }
  switch (stop.kind) {
    case "tab": {
      const tab = tabNames.get(stop.tabId) ?? "";
      if (snapshot.entries.some((entry) => !entry.elsewhere)) {
        return gt`Press ${{ key }} again to switch to ${{ tab }}`;
      }
      return gt`This tab is done. ${{ key }} again for ${{ tab }}`;
    }
    case "newThread":
      if (isWaiting) return gt`This is the last thread. ${{ key }} again for a new thread`;
      return gt`Caught up. ${{ key }} again for a new thread`;
  }
}

/** Fork: under the composer, the open thread on the left and the next one on the right. */
export function UpNextLine() {
  const snapshot = useUpNextStore((state) => state.snapshot);
  const stopped = useUpNextStore((state) => currentUpNextStop(state) !== null);
  const passesDraft = useUpNextStore(
    ({ passingDraft, snapshot: shown }) =>
      passingDraft !== null && passingDraft === shown?.routeKey,
  );
  const nextKey = useNextKeyLabel();
  const gt = useGT();
  // The list belongs to the main window. In a popped-out thread its buttons would act on that one.
  const isMainWindow = useOwnerWindow() === window;
  if (snapshot === null || !isMainWindow) return null;
  const { open, entries } = snapshot;
  const next = upNextThread(snapshot);
  const askCount = entries.filter((entry) => entry.waitsFor !== null).length;
  const elsewhereCount = entries.filter((entry) => entry.elsewhere).length;
  const counts = [
    askCount > 0 ? gt`${{ askCount }} need an answer` : null,
    elsewhereCount > 0 ? gt`${{ elsewhereCount }} in other tabs` : null,
  ].filter(Boolean);
  return (
    <div
      data-up-next-line=""
      className={cn(
        "pointer-events-auto relative mx-auto flex min-h-8 w-full max-w-(--chat-content-max-width) items-center gap-2 px-2 pt-1.5 text-xs text-muted-foreground",
        // Hides the chat behind the line and the space below it. No `isolate` here: the glass goes under
        // the composer, or it would cover the shadow of a theme.
        "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:-bottom-[calc(env(safe-area-inset-bottom)+1rem)] before:-z-1 before:surface-glass sm:before:-bottom-[calc(env(safe-area-inset-bottom)+1.25rem)]",
      )}
    >
      {open !== null && (open.waitsFor !== null || open.fromList) ? (
        <LaterButton open={open} />
      ) : null}
      {open !== null && open.waitsFor !== null ? (
        <span className="flex shrink-0 items-center gap-1 font-medium text-foreground">
          <UpNextStatusIcon entry={open} />
          {open.waitsFor === "approval" ? gt`Needs approval` : gt`Needs an answer`}
        </span>
      ) : passesDraft ? (
        <span className="flex shrink-0 items-center gap-1 font-medium text-foreground">
          <SquarePenIcon className="size-3.5 text-warning-foreground" />
          <T>Unsent draft</T>
        </span>
      ) : null}
      <div className="ml-auto flex min-w-0 items-center gap-2" aria-live="polite">
        {stopped || next === null ? (
          <Button
            size="xs"
            variant="ghost-muted"
            className="min-w-0 shrink"
            onClick={() => goOn({ kind: "press" })}
          >
            <span className="min-w-0 truncate">
              <StopText snapshot={snapshot} />
            </span>
            <ArrowRightIcon />
          </Button>
        ) : (
          <>
            {counts.length > 0 ? (
              <span className="hidden shrink-0 sm:inline">{counts.join(" · ")}</span>
            ) : null}
            <Button
              size="xs"
              variant="ghost-muted"
              className="min-w-0 shrink"
              aria-label={gt`Next: ${{ title: next.thread.title }}`}
              onClick={() => goOn({ kind: "press" })}
            >
              <UpNextStatusIcon entry={next} />
              <span className="min-w-0 truncate">{next.thread.title}</span>
              {nextKey === null ? <ArrowRightIcon /> : <Kbd>{nextKey}</Kbd>}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
