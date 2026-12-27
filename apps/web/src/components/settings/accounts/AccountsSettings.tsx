import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useAtomValue } from "@effect/atom-react";
import {
  type AccountAction,
  accountFailureText,
  type AccountGroup,
  type AccountRow,
  accountsView,
} from "@t3tools/client-runtime/fork/accounts";
import { resolveNewThreadModelSelection } from "@t3tools/client-runtime/fork/accountPicker";
import { accountQuestion, ACCOUNTS_COPY as COPY } from "@t3tools/client-runtime/fork/accountsCopy";
import { providerSignOutNote } from "@t3tools/client-runtime/provider-sign-in";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { AccountEdit } from "@t3tools/contracts/forkInstanceRollover";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { startSelection } from "@t3tools/shared/forkAccounts";
import { useNavigate } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import { EllipsisIcon, EyeIcon, EyeOffIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useComposerDraftStore } from "../../../composerDraftStore";
import { useNowMinute } from "../../../hooks/useNowMinute";
import {
  usePersistEnvironmentProviderInstanceMutation,
  usePrimarySettings,
} from "../../../hooks/useSettings";
import { ensureLocalApi } from "../../../localApi";
import { resolveProjectDefaultProviderModelSelection } from "../../../providerInstances";
import type { EnvironmentPresentation } from "../../../state/environments";
import { useEnvironmentQueryData } from "../../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { textDirection } from "../../../textDirection";
import { formatUpcomingTimestamp } from "../../../timestampFormat";
import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";
import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
import { DraftInput } from "../../ui/draft-input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { WizardHeader, WizardPopup } from "../../ui/wizard";
import { ForkSettingsSlot } from "../ForkSettingsSlot";
import { ProviderWizardAuthenticationStep } from "../ProviderWizardAuthenticationStep";
import { SettingsGroup } from "../SettingsGroup";
import { SettingsPageContainer, SettingsSearchTarget } from "../settingsLayout";
import { useSettingsScope } from "../SettingsScopeContext";
import { AccountRowItem } from "./AccountRowItem";
import { AddAccountDialog } from "./AddAccountDialog";

/** Fork: Settings > Accounts, the accounts of one machine and the groups that they are in. */
export function AccountsSettingsPanel() {
  const { environment } = useSettingsScope();
  const serverConfig = environment?.serverConfig ?? null;
  return (
    <SettingsPageContainer>
      <SettingsGroup>
        <ForkSettingsSlot place="accounts-switch" />
      </SettingsGroup>
      {environment === null || serverConfig === null ? null : (
        <MachineAccounts
          key={environment.environmentId}
          environment={environment}
          serverConfig={serverConfig}
        />
      )}
    </SettingsPageContainer>
  );
}

const isClaude = ({ driver }: { readonly driver: ProviderDriverKind }) => driver === "claudeAgent";

type Editing =
  | { readonly kind: "add"; readonly group: string; readonly beside: ProviderInstanceId }
  | { readonly kind: "sign-in"; readonly instanceId: ProviderInstanceId; readonly name: string }
  | { readonly kind: "rename"; readonly id: string };

function MachineAccounts(props: {
  readonly environment: EnvironmentPresentation;
  readonly serverConfig: NonNullable<EnvironmentPresentation["serverConfig"]>;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environment, serverConfig } = props;
  const { environmentId, label } = environment;
  const { settings } = serverConfig;
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const sharing = useEnvironmentQueryData(
    serverEnvironment.accountsSharing({ environmentId, input: {} }),
  );
  // The tick is UTC without saying so.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const timestampFormat = usePrimarySettings((current) => current.timestampFormat);
  const lastUsed = useComposerDraftStore((state) =>
    state.stickyActiveProvider === null
      ? null
      : (state.stickyModelSelectionByProvider[state.stickyActiveProvider] ?? null),
  );
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const silent = { reportFailure: false, reportDefect: false };
  const editAccounts = useAtomCommand(serverEnvironment.editAccounts, silent);
  const shareAccount = useAtomCommand(serverEnvironment.shareAccount, silent);
  const signOut = useAtomCommand(serverEnvironment.logoutProviderAuth, silent);
  const mutateInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [showAddresses, setShowAddresses] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const locked =
    !canManage || !canWrite || isManagedSettingPath(serverConfig.managedPolicy, "instanceRollover");
  const view = accountsView({
    settings,
    providers,
    sharing: sharing ?? [],
    start:
      settings.defaultModelSelection == null
        ? startSelection(
            { settings, providers },
            null,
            lastUsed ?? resolveProjectDefaultProviderModelSelection(providers, settings, null),
          )
        : resolveNewThreadModelSelection({
            defaultSelection: settings.defaultModelSelection,
            fallbackSelection: settings.fallbackModelSelection ?? null,
            settings,
            providers,
            now,
          }).selection,
    fullStartHint: msg("New threads start here"),
    now,
    timeOf: (iso) => formatUpcomingTimestamp(iso, timestampFormat, now, undefined, m),
    os: serverConfig.environment.platform.os,
  });
  const switching = settings.instanceRollover.enabled;

  const run = async (call: Promise<AtomCommandResult<unknown, unknown>>) => {
    const result = await call;
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`The accounts did not change`,
        description: accountFailureText(result, m),
      }),
    );
  };
  const edit = (input: AccountEdit) => run(editAccounts({ environmentId, input }));

  const act = async (row: AccountRow, action: AccountAction) => {
    const { instanceId, name } = row;
    if (action.edit !== undefined) return edit(action.edit);
    const { dialogs } = ensureLocalApi();
    switch (action.id) {
      case "sign-in":
        return setEditing({ kind: "sign-in", instanceId, name });
      case "rename":
        return setEditing({ kind: "rename", id: instanceId });
      case "settings":
        return navigate({ to: "/settings/providers", search: { instanceId } });
    }
    const question = accountQuestion(action.id, row, label);
    if (question === undefined) return;
    const provider = providers.find((entry) => entry.instanceId === instanceId);
    const note = action.id === "sign-out" && provider ? providerSignOutNote(provider, label) : null;
    const text = [question.title, question.message, note].flatMap((line) =>
      line === null ? [] : [m(line)],
    );
    const confirmed = await dialogs.confirm(text.join("\n"), {
      variant: action.destructive ? "destructive" : "default",
    });
    if (!confirmed) return;
    const target = { environmentId, input: { instanceId } };
    if (action.id === "share") return run(shareAccount(target));
    if (action.id === "sign-out") return run(signOut(target));
    return run(mutateInstance({ operation: "remove", instanceId }));
  };
  const rowOf = (row: AccountRow, position: number | null, count: number) => (
    <AccountRowItem
      key={row.instanceId}
      row={row}
      position={position}
      count={count}
      showAddress={showAddresses}
      disabled={locked}
      renaming={editing?.kind === "rename" && editing.id === row.instanceId}
      onRename={(name) => {
        setEditing(null);
        if (name.trim() !== "" && name.trim() !== row.name)
          void edit({ type: "rename", instanceId: row.instanceId, name: name.trim() });
      }}
      onAction={(action) => void act(row, action)}
    />
  );
  const empty = view.groups.length === 0 && view.ungrouped.length === 0;
  // The only Claude account so far: the next one starts a group with it.
  const claudeRows = [...view.groups.flatMap(({ rows }) => rows), ...view.ungrouped].filter(
    isClaude,
  );
  const aloneClaude = claudeRows.length === 1 ? view.ungrouped.find(isClaude) : undefined;

  return (
    <SettingsSearchTarget id="account-groups" className="@container/accounts flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-3 sm:px-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{m(COPY.groups)}</h2>
          <p className="text-xs text-muted-foreground">
            {m(
              empty
                ? COPY.noAccounts
                : !canManage || !canWrite
                  ? COPY.readOnly
                  : switching
                    ? COPY.groupsDescription
                    : COPY.groupsDescriptionOff,
            )}
          </p>
        </div>
        {empty ? null : (
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            onClick={() => setShowAddresses(!showAddresses)}
          >
            {showAddresses ? <EyeOffIcon /> : <EyeIcon />}
            {m(showAddresses ? COPY.hideAddresses : COPY.showAddresses)}
          </Button>
        )}
      </div>
      {view.groups.map((group) => (
        <GroupCard
          key={group.id}
          group={group}
          locked={locked}
          renaming={editing?.kind === "rename" && editing.id === group.id}
          onStartRename={() => setEditing({ kind: "rename", id: group.id })}
          onRename={(name) => {
            setEditing(null);
            if (name.trim() !== "" && name.trim() !== group.name)
              void edit({ type: "rename-group", group: group.id, name: name.trim() });
          }}
          onMove={(instanceId, position) =>
            void edit({ type: "place", instanceId, group: group.id, position })
          }
          onAdd={() => {
            const beside = group.rows[0]?.instanceId;
            if (beside !== undefined && isClaude(group))
              setEditing({ kind: "add", group: group.name, beside });
            else void navigate({ to: "/settings/providers" });
          }}
        >
          {group.rows.map((row, index) => rowOf(row, index + 1, group.rows.length))}
        </GroupCard>
      ))}
      {view.ungrouped.length === 0 ? null : (
        <SettingsGroup>
          <CardHeader
            title={<h3 className="text-sm font-semibold">{m(COPY.ungrouped)}</h3>}
            detail={m(COPY.ungroupedDescription)}
            actions={
              aloneClaude === undefined ? null : (
                <AddButton
                  locked={locked}
                  onClick={() =>
                    setEditing({
                      kind: "add",
                      group: aloneClaude.name,
                      beside: aloneClaude.instanceId,
                    })
                  }
                />
              )
            }
          />
          <DndContext>
            <SortableContext items={[]}>
              <ul className="divide-y divide-border/50">
                {view.ungrouped.map((row) => rowOf(row, null, 1))}
              </ul>
            </SortableContext>
          </DndContext>
        </SettingsGroup>
      )}
      {view.ungrouped.length === 0 ? null : (
        <Menu>
          <MenuTrigger
            disabled={locked}
            render={<Button type="button" size="sm" variant="outline" className="self-start" />}
          >
            <PlusIcon />
            {m(COPY.addGroup)}
          </MenuTrigger>
          <MenuPopup align="start">
            {view.ungrouped.map(({ instanceId, name }) => (
              <MenuItem key={instanceId} onClick={() => void edit({ type: "start", instanceId })}>
                {gt`Start with ${{ name }}`}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
      {editing?.kind === "add" ? (
        <AddAccountDialog
          environmentId={environmentId}
          machine={label}
          group={editing.group}
          beside={editing.beside}
          showAddresses={showAddresses}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {editing?.kind === "sign-in" ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setEditing(null))}>
          <WizardPopup>
            <WizardHeader
              title={
                <T>
                  Sign in to <Var>{editing.name}</Var>
                </T>
              }
              description={
                <T>
                  On <Var>{label}</Var>
                </T>
              }
            />
            <ProviderWizardAuthenticationStep
              environmentId={environmentId}
              environmentLabel={label}
              instanceId={editing.instanceId}
              onFinish={() => setEditing(null)}
            />
          </WizardPopup>
        </Dialog>
      ) : null}
    </SettingsSearchTarget>
  );
}

function AddButton(props: { readonly locked: boolean; readonly onClick: () => void }) {
  const m = useMessages();
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={props.locked}
      onClick={props.onClick}
    >
      <PlusIcon />
      {m(COPY.addAccount)}
    </Button>
  );
}

function CardHeader(props: {
  readonly driver?: ProviderDriverKind;
  readonly title: ReactNode;
  readonly detail: ReactNode;
  readonly actions: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-xl bg-muted/40 py-2 ps-4 pe-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5">
        {props.driver === undefined ? null : (
          <ProviderInstanceIcon driverKind={props.driver} displayName="" showBadge={false} />
        )}
        {props.title}
        <span className="text-xs text-muted-foreground">{props.detail}</span>
      </div>
      <div className="ms-auto flex items-center gap-1.5">{props.actions}</div>
    </div>
  );
}

function GroupCard(props: {
  readonly group: AccountGroup;
  readonly locked: boolean;
  readonly renaming: boolean;
  readonly onStartRename: () => void;
  readonly onRename: (name: string) => void;
  readonly onMove: (instanceId: ProviderInstanceId, position: number) => void;
  readonly onAdd: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, locked } = props;
  const { name, rows } = group;
  const ids = rows.map(({ instanceId }) => instanceId);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    const from = ids.findIndex((id) => id === active.id);
    const to = ids.findIndex((id) => id === over?.id);
    const moved = ids[from];
    if (moved !== undefined && to !== -1 && from !== to) props.onMove(moved, to);
  };
  return (
    <SettingsGroup>
      <CardHeader
        driver={group.driver}
        title={
          props.renaming ? (
            <DraftInput
              autoFocus
              size="compact"
              value={name}
              aria-label={m(COPY.groupName)}
              onCommit={props.onRename}
              onBlur={() => props.onRename(name)}
            />
          ) : (
            <h3 className="text-sm font-semibold" dir={textDirection(name)}>
              {name}
            </h3>
          )
        }
        detail={gt`${plural({ count: rows.length }, { one: part`${{ count: rows.length }} account`, other: part`${{ count: rows.length }} accounts` })}`}
        actions={
          <>
            <AddButton locked={locked} onClick={props.onAdd} />
            <Menu>
              <MenuTrigger
                disabled={locked}
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`More actions for the group ${{ name }}`}
                  />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={props.onStartRename}>{gt`Rename the group…`}</MenuItem>
              </MenuPopup>
            </Menu>
          </>
        }
      />
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <ol
            aria-label={gt`Accounts of ${{ group: name }}, first choice first`}
            className="divide-y divide-border/50"
          >
            {props.children}
          </ol>
        </SortableContext>
      </DndContext>
      {group.extraUsage.map((account) => (
        <p key={account} className="flex gap-2.5 px-4 py-3 text-xs">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>
            <T>
              <strong className="font-medium">
                Extra usage is on for <Var>{account}</Var>.
              </strong>{" "}
              At its limit, a running thread probably stays on this account and costs API prices. T3
              Code does not change this. You change it at claude.ai.
            </T>
          </span>
        </p>
      ))}
    </SettingsGroup>
  );
}
