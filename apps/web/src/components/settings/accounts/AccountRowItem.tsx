import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { AccountAction, AccountRow } from "@t3tools/client-runtime/fork/accounts";
import { ACCOUNTS_COPY as COPY } from "@t3tools/client-runtime/fork/accountsCopy";
import { useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleSlashIcon,
  ClockIcon,
  EllipsisIcon,
  GripVerticalIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { cn } from "../../../lib/utils";
import { textDirection } from "../../../textDirection";
import { Button } from "../../ui/button";
import { DraftInput } from "../../ui/draft-input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { redactedPlaceholder } from "../RedactedSensitiveText";

const TONE_ICONS = {
  ready: <CheckIcon className="text-success" />,
  waiting: <ClockIcon className="text-warning" />,
  attention: <TriangleAlertIcon className="text-warning" />,
  muted: <CircleSlashIcon className="text-muted-foreground" />,
} as const;

export function AccountRowItem(props: {
  readonly row: AccountRow;
  /** Its place in the order of the group, or null outside a group. */
  readonly position: number | null;
  readonly count: number;
  readonly showAddress: boolean;
  readonly disabled: boolean;
  readonly renaming: boolean;
  readonly onRename: (name: string) => void;
  readonly onAction: (action: AccountAction) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row, position, disabled } = props;
  const { name, email } = row;
  const sortable = position !== null && props.count > 1 && !disabled;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: row.instanceId, disabled: !sortable });
  const button = row.actions.find(({ id }) => id === row.button);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "grid min-h-16 grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-3 @min-[34rem]/accounts:grid-cols-[2.25rem_minmax(0,12rem)_minmax(0,1fr)_auto_auto]",
        isDragging && "relative z-10 rounded-lg bg-card shadow-md",
      )}
    >
      <span
        className="flex items-center gap-1 self-start pt-0.5 text-sm tabular-nums text-muted-foreground @min-[34rem]/accounts:self-center @min-[34rem]/accounts:pt-0"
        aria-label={position === null ? undefined : gt`Place ${{ position }}`}
      >
        <span
          ref={setActivatorNodeRef}
          {...listeners}
          aria-hidden
          className={cn(
            "flex size-4 items-center justify-center",
            sortable
              ? "cursor-grab touch-none text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
              : "invisible",
          )}
        >
          <GripVerticalIcon className="size-3.5" />
        </span>
        {position}
      </span>
      <span className="min-w-0 text-sm">
        {props.renaming ? (
          <DraftInput
            autoFocus
            size="compact"
            value={name}
            aria-label={m(COPY.accountName)}
            onCommit={props.onRename}
            onBlur={() => props.onRename(name)}
          />
        ) : (
          <span className="block truncate font-medium" dir={textDirection(name)}>
            {name}
          </span>
        )}
        {email === undefined ? null : (
          <span
            className={cn(
              "block truncate text-xs text-muted-foreground",
              !props.showAddress && "select-none blur-xs",
            )}
            dir="ltr"
            aria-hidden={!props.showAddress}
          >
            {props.showAddress ? email : redactedPlaceholder(email)}
          </span>
        )}
      </span>
      <span className="col-start-2 flex min-w-0 items-start gap-2 text-sm @min-[34rem]/accounts:col-start-auto [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0">
        {TONE_ICONS[row.tone]}
        <span className="min-w-0">
          <span className="block font-medium">{m(row.status)}</span>
          <span className="block text-xs text-muted-foreground">{m(row.hint)}</span>
        </span>
      </span>
      {/* Phones put the button below the state, so neither squeezes the other. */}
      <span className="col-start-2 @min-[34rem]/accounts:col-start-4 @min-[34rem]/accounts:row-start-1">
        {row.button === undefined ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => props.onAction(button ?? { id: row.button!, title: m(COPY.signIn) })}
          >
            {m(row.button === "share" ? COPY.shareAgain : COPY.signIn)}
          </Button>
        )}
      </span>
      <span className="col-start-3 row-start-1 @min-[34rem]/accounts:col-start-5">
        <Menu>
          <MenuTrigger
            disabled={disabled}
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt`More actions for ${{ name }}`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {row.actions.map((action) => (
              <MenuItem
                key={action.id}
                variant={action.destructive ? "destructive" : "default"}
                onClick={() => props.onAction(action)}
              >
                {m(action.title)}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </span>
    </li>
  );
}
