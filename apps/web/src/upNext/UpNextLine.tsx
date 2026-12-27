import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuleStatus } from "@t3tools/client-runtime/fork/threadRules";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, ChevronDownIcon, ClockIcon } from "lucide-react";

import { Button } from "../components/ui/button";
import { Group } from "../components/ui/group";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";
import { Kbd } from "../components/ui/kbd";
import { toastManager } from "../components/ui/toast";
import { pickSnoozePreset, resolveSnoozePresets } from "../components/Sidebar.snooze";
import { useClientSettings } from "../hooks/useSettings";
import { useThreadActions } from "../hooks/useThreadActions";
import { UpNextStatusIcon, useNextKeyLabel } from "./upNextParts";
import {
  currentUpNextStop,
  goOnFromUpNext,
  leaveForLater,
  openUpNextEntry,
  type UpNextOpenThread,
  type UpNextSnapshot,
  useUpNextStore,
} from "./upNextStore";

/** "Later": the bottom of the list with a click, or a snooze time from the arrow. */
function LaterButton({ open }: { readonly open: UpNextOpenThread }) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { snoozeThread } = useThreadActions();
  const { thread } = open;
  // T3 cannot snooze an approval, so there is no time to pick.
  const canSnooze = threadRuleStatus(thread) !== "approval";
  const presets = () => resolveSnoozePresets(new Date(), timestampFormat, thread.environmentId, m);
  const snooze = async (id: string) => {
    const preset = pickSnoozePreset(presets(), id, timestampFormat, thread.environmentId, m);
    if (!preset) return;
    const result = await snoozeThread(
      scopeThreadRef(thread.environmentId, thread.id),
      preset.snoozedUntil,
    );
    if (result._tag === "Success") return goOnFromUpNext();
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({ type: "error", title: m(msg("Could not snooze thread")) });
  };
  return (
    <Group>
      <Button size="xs" variant="outline" onClick={leaveForLater}>
        <ClockIcon />
        <T>Later</T>
      </Button>
      {canSnooze ? (
        <Menu>
          <MenuTrigger
            render={<Button size="icon-xs" variant="outline" />}
            aria-label={gt`Choose when`}
          >
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="start" side="top">
            <MenuItem onClick={leaveForLater}>
              <T>Bottom of the list</T>
            </MenuItem>
            <MenuSeparator />
            {presets().map((preset) => (
              <MenuItem key={preset.id} onClick={() => void snooze(preset.id)}>
                {preset.label}
              </MenuItem>
            ))}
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
  const { view, workingCount, tabNames } = snapshot;
  const leftCount = view.leftCount;
  const key = nextKey ?? gt`The next key`;
  if (stop === null) {
    if (leftCount > 0) return gt`End of the list · ${{ leftCount }} left for later`;
    return workingCount > 0 ? gt`Caught up · ${{ workingCount }} working` : gt`Caught up`;
  }
  switch (stop.kind) {
    case "later":
      return gt`This thread waits for you. ${{ key }} again for later`;
    case "tab": {
      const tab = tabNames.get(stop.tabId) ?? "";
      return gt`This tab is done. ${{ key }} again for ${{ tab }}`;
    }
    case "again":
      return gt`End of the list. ${{ key }} again for the ${{ leftCount }} left for later`;
    case "newThread":
      return gt`Caught up. ${{ key }} again for a new thread`;
  }
}

/** Fork: under the composer, the open thread on the left and the next one on the right. */
export function UpNextLine() {
  const snapshot = useUpNextStore((state) => state.snapshot);
  const stopped = useUpNextStore((state) => currentUpNextStop(state) !== null);
  const nextKey = useNextKeyLabel();
  const gt = useGT();
  if (snapshot === null) return null;
  const { open, view } = snapshot;
  const { next } = view;
  const askCount = view.entries.filter((entry) => entry.asks).length;
  const elsewhereCount = view.entries.filter((entry) => entry.elsewhere).length;
  const counts = [
    askCount > 0 ? gt`${{ askCount }} need an answer` : null,
    elsewhereCount > 0 ? gt`${{ elsewhereCount }} in other tabs` : null,
  ].filter(Boolean);
  return (
    <div
      data-up-next-line=""
      className="pointer-events-auto mx-auto flex min-h-8 w-full max-w-(--chat-content-max-width) items-center gap-2 px-2 pt-1.5 text-xs text-muted-foreground"
    >
      {open !== null && (open.asks || open.fromList) ? <LaterButton open={open} /> : null}
      <div className="ml-auto flex min-w-0 items-center gap-2" aria-live="polite">
        {stopped || next === null ? (
          <span className="truncate">
            <StopText snapshot={snapshot} />
          </span>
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
              onClick={() => openUpNextEntry(next.key)}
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
