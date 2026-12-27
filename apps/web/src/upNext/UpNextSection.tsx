import { isLeftForLater, type UpNextEntry } from "@t3tools/client-runtime/fork/upNext";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, SlidersHorizontalIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useSidebar } from "../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import { cn } from "../lib/utils";
import * as Schema from "effect/Schema";
import { UpNextRulesEditor } from "./UpNextRulesEditor";
import { upNextFacts, UpNextStatusIcon, upNextReason, upNextWait } from "./upNextParts";
import { openUpNextEntry, type UpNextSnapshot, useUpNextStore } from "./upNextStore";

const ROWS = 4;

function EntryRow(props: {
  readonly entry: UpNextEntry;
  readonly isNext: boolean;
  readonly kept: boolean;
  readonly left: boolean;
  readonly minute: string;
  readonly names: UpNextSnapshot["names"];
  readonly onOpen: () => void;
}) {
  const { entry, isNext, kept, left } = props;
  const gt = useGT();
  const m = useMessages();
  const wait = upNextWait(entry, props.minute, m);
  const placed =
    entry.place === "top"
      ? gt`put on top`
      : entry.place === "bottom"
        ? gt`at the bottom`
        : upNextReason(entry, m);
  const state = left ? gt`left for later` : isNext && kept ? gt`kept next` : null;
  const facts = [entry.thread.title, ...upNextFacts(entry, props.names, m), placed, wait, state]
    .filter(Boolean)
    .join(" · ");
  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={isNext ? gt`Next: ${{ facts }}` : facts}
              onClick={props.onOpen}
              className={cn(
                "flex w-full min-w-0 cursor-pointer flex-col rounded-md px-2 py-1 text-left text-xs hover:bg-accent",
                isNext && "bg-accent/60",
                left && "opacity-60",
              )}
            />
          }
        >
          <span className="flex w-full min-w-0 items-center gap-1.5">
            <UpNextStatusIcon entry={entry} />
            <span className={cn("min-w-0 flex-1 truncate", isNext && "font-medium")}>
              {entry.thread.title}
            </span>
            <span className="shrink-0 text-muted-foreground">{state ?? wait}</span>
          </span>
          {entry.mark?.note === undefined ? null : (
            <span className="truncate pl-5 text-muted-foreground">{entry.mark.note}</span>
          )}
        </TooltipTrigger>
        <TooltipPopup side="right">{facts}</TooltipPopup>
      </Tooltip>
    </li>
  );
}

/**
 * Fork: the Up next list at the top of the sidebar, because it covers every tab and machine. It
 * shows only while the setting is on.
 */
export function UpNextSection() {
  const snapshot = useUpNextStore((state) => state.snapshot);
  const left = useUpNextStore((state) => state.left);
  const [open, setOpen] = useLocalStorage("t3code:up-next:open", true, Schema.Boolean);
  const [showAll, setShowAll] = useState(false);
  const gt = useGT();
  const minute = useNowMinute();
  const { setOpenMobile } = useSidebar();
  if (snapshot === null) return null;
  const { view, offline, names, open: openThread } = snapshot;
  const { entries, next } = view;
  const shown = showAll ? entries : entries.slice(0, ROWS);
  const moreCount = entries.length - ROWS;
  const isElsewhere = (entry: UpNextEntry | undefined) =>
    entry !== undefined && snapshot.tabs !== "all" && !entry.inOpenTab;
  const offlineCount = offline.length;
  const offlineMachines = [
    ...new Set(offline.map(({ thread }) => names.get(thread.environmentId))),
  ].join(", ");
  return (
    <section aria-label={gt`Up next`} className="mb-1 px-2" data-up-next="">
      <div className="flex h-7 items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ChevronRightIcon className={cn("size-3 shrink-0", open && "rotate-90")} />
          <T>Up next</T>
          <span className="tabular-nums opacity-70">{entries.length}</span>
          <span className="min-w-0 flex-1 truncate font-normal">
            {offlineCount > 0
              ? gt`${{ offlineCount }} hidden · ${{ offlineMachines }} offline`
              : entries.length === 0
                ? openThread !== null && openThread.waitsFor !== null
                  ? gt`Only the open thread waits.`
                  : gt`No thread wants you.`
                : open
                  ? null
                  : next?.thread.title}
          </span>
        </button>
        <Popover>
          <PopoverTrigger
            render={<Button size="icon-micro" variant="ghost-muted" />}
            aria-label={gt`Rules of Up next`}
          >
            <SlidersHorizontalIcon />
          </PopoverTrigger>
          <PopoverPopup width="md" align="start" padding="compact">
            <div className="max-h-[70vh] overflow-y-auto">
              <UpNextRulesEditor />
            </div>
          </PopoverPopup>
        </Popover>
      </div>
      {!open || entries.length === 0 ? null : (
        <ul className={cn("flex flex-col", showAll && "max-h-64 overflow-y-auto")}>
          {shown.map((entry, index) => [
            // A kept or placed thread can stand between the groups, so each group has its heading.
            isElsewhere(entry) !== isElsewhere(shown[index - 1]) ? (
              <li key={`group:${entry.key}`} className="px-2 pt-1 text-2xs text-muted-foreground">
                {isElsewhere(entry) ? <T>Other tabs</T> : <T>This tab</T>}
              </li>
            ) : null,
            <EntryRow
              key={entry.key}
              entry={entry}
              isNext={entry === next}
              kept={view.kept}
              left={isLeftForLater(entry, left)}
              minute={minute}
              names={names}
              onOpen={() => {
                setOpenMobile(false);
                openUpNextEntry(entry.key);
              }}
            />,
          ])}
        </ul>
      )}
      {open && moreCount > 0 ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setShowAll(!showAll)}>
          {showAll ? <T>Show fewer</T> : gt`${{ moreCount }} more`}
        </Button>
      ) : null}
    </section>
  );
}
