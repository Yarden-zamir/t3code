import { useAtomValue } from "@effect/atom-react";
import { accountResets } from "@t3tools/client-runtime/fork/accountPicker";
import { accountRow } from "@t3tools/client-runtime/fork/accountRow";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useNavigate } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";
import { CheckIcon, ChevronRightIcon } from "lucide-react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useNowAfterDeadlines } from "../../hooks/useDeadline";
import { useClientSettings } from "../../hooks/useSettings";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { OPTION_ROW } from "./ComposerModelEffort";
import { composerFloatingLayerProps } from "./composerEventScope";

const NONE = Atom.make(null);

/** Fork: which account of the picked group runs the thread, and its move to another one. */
export function ComposerAccountRow(props: {
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly draftId?: DraftId | undefined;
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly model: string | null | undefined;
}) {
  const { threadRef, draftId, instanceId, model } = props;
  const resolve = useMessages();
  const navigate = useNavigate();
  const thread = useAtomValue(
    threadRef ? environmentThreadShells.threadShellAtom(threadRef) : NONE,
  );
  const draft = useComposerDraftStore((store) =>
    draftId ? store.draftThreadsByThreadKey[draftId] : undefined,
  );
  const place = thread ?? draft;
  const environmentId = place?.environmentId ?? null;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const project = useAtomValue(place ? environmentProjects.projectAtom(place) : NONE);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const now = useNowAfterDeadlines(
    accountResets(config?.settings ?? DEFAULT_SERVER_SETTINGS, config?.providers ?? []),
  );
  const row = accountRow({
    config,
    projectId: place?.projectId ?? null,
    cwd: place?.worktreePath ?? project?.workspaceRoot ?? null,
    selection: instanceId && model ? { instanceId, model } : null,
    thread,
    now,
    timeOf: (iso) => formatUpcomingTimestamp(iso, timestampFormat, now, undefined, resolve),
    resolve,
    move: useOrchestrationCommand(threadEnvironment.moveToAccount, { reportFailure: false }),
    onFailure: (title, description) =>
      toastManager.add(stackedThreadToast({ type: "error", title, description })),
  });
  if (row === undefined) return null;
  return (
    // A modal menu would cover the picker, so the next click there would only close it.
    <Menu modal={false}>
      <MenuTrigger
        render={
          <button
            type="button"
            data-effort-row
            aria-label={`${row.label}: ${row.value}`}
            className={OPTION_ROW}
          />
        }
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-muted-foreground text-xs">{row.label}</span>
          <span className="whitespace-normal text-start wrap-anywhere">{row.value}</span>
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
        <p className="px-2 pt-1 pb-1.5 text-muted-foreground text-xs">{row.note}</p>
        {row.accounts.map(({ id, name, status, isOwn, onMove }) => (
          <MenuItem key={id} disabled={!onMove} onClick={onMove}>
            <span className="flex min-w-0 flex-1 flex-col">
              <span dir="auto" className="truncate">
                {name}
              </span>
              <span className="text-muted-foreground text-xs">{status}</span>
            </span>
            {isOwn ? <CheckIcon aria-hidden="true" /> : null}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onClick={() => void navigate({ to: "/settings/accounts" })}>
          {row.settings}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
