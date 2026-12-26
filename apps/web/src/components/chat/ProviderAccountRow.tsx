import { accountRow } from "@t3tools/client-runtime/fork/accountRow";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { type GroupPickerProps, useGroupPlace } from "../../lib/accountGroups";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { composerFloatingLayerProps } from "./composerEventScope";

/** Fork: the account of the picked group. Another one is a pick of that provider instance. */
export function ProviderAccountRow(
  props: GroupPickerProps & {
    readonly model: string;
    readonly hideAccounts?: boolean;
    readonly getModelDisabledReason?: (id: ProviderInstanceId, model: string) => string | null;
    readonly onPick: (instanceId: ProviderInstanceId, model: string) => void;
  },
) {
  const { activeInstanceId: instanceId, model } = props;
  const resolve = useMessages();
  const timestampFormat = useClientSettings((client) => client.timestampFormat);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const row = accountRow({
    ...useGroupPlace(props),
    selection: { instanceId, model },
    now,
    timeOf: (iso) => formatUpcomingTimestamp(iso, timestampFormat, now, undefined, resolve),
    resolve,
  });
  if (row === undefined || props.selectedModels !== undefined || props.hideAccounts) return null;
  return (
    // A modal menu would cover the picker, so the next click there would only close it.
    <Menu modal={false}>
      <MenuTrigger
        render={
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-2 border-t border-border/70 px-4 py-2 text-start text-sm outline-none hover:bg-foreground/5 focus-visible:bg-foreground/9 data-popup-open:bg-foreground/9"
          />
        }
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-muted-foreground text-xs">{row.label}</span>
          <span className="truncate">{row.current.name}</span>
          <span className="text-muted-foreground text-xs">{row.current.status}</span>
          {row.note ? <span className="text-muted-foreground text-xs">{row.note}</span> : null}
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className="-me-1 size-3.5 shrink-0 text-muted-foreground"
        />
      </MenuTrigger>
      <MenuPopup
        side="right"
        align="end"
        sideOffset={6}
        collisionAvoidance={{ fallbackAxisSide: "end" }}
        className="max-w-72"
        data-model-picker-option-menu
        {...composerFloatingLayerProps}
      >
        <MenuRadioGroup
          aria-label={row.label}
          value={instanceId}
          onValueChange={(id: ProviderInstanceId) => props.onPick(id, model)}
        >
          {row.accounts.map((account) => {
            const reason =
              account.instanceId === instanceId
                ? null
                : props.getModelDisabledReason?.(account.instanceId, model);
            return (
              <MenuRadioItem
                key={account.instanceId}
                value={account.instanceId}
                closeOnClick
                disabled={!account.canRun || Boolean(reason)}
              >
                <span className="flex items-center gap-3">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span dir="auto" className="truncate">
                      {account.name}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {(account.canRun && reason) || account.status}
                    </span>
                  </span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
