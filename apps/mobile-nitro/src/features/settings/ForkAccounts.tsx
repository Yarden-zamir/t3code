import { useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  type AccountAction,
  accountFailureText,
  accountInput,
  type AccountLook,
  type AccountRow,
  accountsView,
  addedAccount,
  createAccountLooker,
  newThreadStart,
  NO_LOOK,
  resetTimeText,
  rolloverSwitchValue,
} from "@t3tools/client-runtime/fork/accounts";
import {
  accountQuestion,
  ACCOUNTS_COPY as COPY,
  planHeadline,
  planWarning,
  SEPARATE_LINES,
  sharedLines,
  sharedTitle,
} from "@t3tools/client-runtime/fork/accountsCopy";
import { MULTIPLE_ACCOUNTS_FAQ_URL } from "@t3tools/client-runtime/new-provider";
import type { ProvidersEnvironment } from "@t3tools/client-runtime/providers-matrix";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { type AccountEdit, proposedAccountFolder } from "@t3tools/contracts/forkInstanceRollover";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { useState, useSyncExternalStore } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { defaultNewThreadModel } from "../../state/newChat.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirm, prompt } from "../../ui/uikit.ts";
import { ActionRow, FieldRow, TextBlock, ToggleRow } from "./controls.tsx";
import { MatrixListRow } from "./EnvironmentMatrix.tsx";

/** This page shows its failures itself. */
const SILENT = { reportFailure: false, reportDefect: false } as const;

const TONE_ICONS = {
  ready: "checkmark.circle",
  waiting: "clock",
  attention: "exclamationmark.triangle",
  muted: "slash.circle",
} as const;

/** Fork: in the server settings, where the switch was, a way to the page that has it now. */
export function ForkAccountsLinkRow() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  return (
    <ActionRow
      icon="arrow.left.arrow.right"
      title={m(COPY.switch)}
      line={m(COPY.linkDescription)}
      onPress={() => navigation.push("Providers")}
    />
  );
}

/** Fork: the accounts of each selected machine and their groups, at the top of Providers. */
export function ForkAccounts(props: { readonly online: ReadonlyArray<ProvidersEnvironment> }) {
  const m = useMessages();
  const machines = props.online.flatMap((environment) =>
    environment.config === null ? [] : [{ environment, config: environment.config }],
  );
  if (machines.length === 0) return null;
  const locked = machines.some(
    ({ environment, config }) =>
      !environment.canWriteSettings ||
      isManagedSettingPath(config.managedPolicy, "instanceRollover"),
  );
  return (
    <>
      <GroupedSection title={m(COPY.title)}>
        <ToggleRow
          title={m(COPY.switch)}
          description={m(COPY.switchDescription)}
          value={rolloverSwitchValue(machines.map(({ config }) => config))}
          disabled={locked}
          onChange={(enabled) => {
            for (const { environment } of machines)
              void runAtomCommand(
                appAtomRegistry,
                serverEnvironment.updateSettings,
                {
                  environmentId: environment.environmentId,
                  input: { patch: { instanceRollover: { enabled } } },
                },
                { reportFailure: true },
              );
          }}
        />
      </GroupedSection>
      {machines.map(({ environment, config }) => (
        <MachineAccounts
          key={environment.environmentId}
          environment={environment}
          config={config}
          labelled={machines.length > 1}
        />
      ))}
    </>
  );
}

function MachineAccounts(props: {
  readonly environment: ProvidersEnvironment;
  readonly config: NonNullable<ProvidersEnvironment["config"]>;
  readonly labelled: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const locale = useFormattingLocale();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  // The tick is UTC without saying so.
  const minute = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  const now = Date.parse(`${minute}:00Z`);
  const { environment, config, labelled } = props;
  const { environmentId, label, providers } = environment;
  const { settings } = config;
  const sharing = useAtomValue(serverEnvironment.accountsSharing({ environmentId, input: {} }));
  const lastModel = useAtomValue(preferencesAtom, (preferences) => preferences.lastModelSelection);
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const disabled =
    !environment.canManage ||
    !environment.canWriteSettings ||
    isManagedSettingPath(config.managedPolicy, "instanceRollover");
  const view = accountsView({
    settings,
    providers,
    sharing: AsyncResult.getOrElse(sharing, () => []),
    start: newThreadStart({
      settings,
      providers,
      lastUsed: defaultNewThreadModel({ ...config, providers: [...providers] }, null, lastModel),
      now,
    }),
    now,
    timeOf: (iso) => resetTimeText(iso, now, locale),
    os: config.environment.platform.os,
  });
  const run = async (call: Promise<AtomCommandResult<unknown, unknown>>) => {
    const result = await call;
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    alert(m(msg("The accounts did not change")), accountFailureText(result, m));
  };
  const edit = (input: AccountEdit) =>
    void run(
      runAtomCommand(
        appAtomRegistry,
        serverEnvironment.editAccounts,
        { environmentId, input },
        SILENT,
      ),
    );
  const openAccount = (instanceId: ProviderInstanceId) =>
    navigation.push("Provider", { environmentId, instanceId });
  const rename = async (title: string, name: string, onName: (name: string) => void) => {
    const next = await prompt({ title, initialValue: name, confirmText: m(msg("Save")) });
    const trimmed = next?.trim() ?? "";
    if (trimmed !== "" && trimmed !== name) onName(trimmed);
  };

  const act = async (row: AccountRow, action: AccountAction) => {
    const { instanceId, name } = row;
    if (action.edit !== undefined) return edit(action.edit);
    if (action.id === "rename")
      return rename(m(COPY.accountName), name, (next) =>
        edit({ type: "rename", instanceId, name: next }),
      );
    const question = accountQuestion(action.id, row, label);
    // Signing in and every other setting of an account are on its own page.
    if (question === undefined) return openAccount(instanceId);
    const confirmed = await confirm({
      title: m(question.title),
      message: m(question.message),
      confirmText: m(question.confirm),
      destructive: action.destructive === true,
    });
    if (!confirmed) return;
    const target = { environmentId, input: { instanceId } };
    if (action.id === "share")
      return run(runAtomCommand(appAtomRegistry, serverEnvironment.shareAccount, target, SILENT));
    if (action.id === "sign-out")
      return run(
        runAtomCommand(appAtomRegistry, serverEnvironment.logoutProviderAuth, target, SILENT),
      );
    const providerInstanceMutation = { operation: "remove", instanceId } as const;
    return run(
      runAtomCommand(
        appAtomRegistry,
        serverEnvironment.mutateProviderInstance,
        { environmentId, input: { patch: {}, providerInstanceMutation } },
        SILENT,
      ),
    );
  };
  const rowOf = (row: AccountRow, position: number | null) => {
    const signIn: ReadonlyArray<AccountAction> =
      row.button === "sign-in" ? [{ id: "sign-in", title: COPY.signIn }] : [];
    const actions = [...signIn, ...row.actions];
    return (
      <MatrixListRow
        key={row.instanceId}
        leading={
          <Icon
            name={TONE_ICONS[row.tone]}
            size={20}
            color={
              row.tone === "ready"
                ? theme.done
                : row.tone === "muted"
                  ? theme.secondary
                  : theme.warning
            }
          />
        }
        title={position === null ? row.name : `${position}. ${row.name}`}
        note={{ tone: "muted", text: `${m(row.status)} · ${m(row.hint)}` }}
        disabled={disabled}
        menu={{
          items: actions.map(({ id, title, destructive }) => ({
            id,
            title: m(title),
            group: "",
            on: false,
            destructive: destructive === true,
          })),
          onSelect: (id) => {
            const action = actions.find((candidate) => candidate.id === id);
            if (action) void act(row, action);
          },
        }}
      />
    );
  };
  const addRow = (key: string, beside: ProviderInstanceId) =>
    addingTo === key ? (
      <AddAccount
        key="add"
        environment={environment}
        beside={beside}
        onClose={(added) => {
          setAddingTo(null);
          if (added !== null) openAccount(added);
        }}
      />
    ) : (
      <ActionRow
        key="add"
        icon="plus"
        title={m(COPY.addAccount)}
        disabled={disabled}
        onPress={() => setAddingTo(key)}
      />
    );
  const titleOf = (name: string) => (labelled ? `${name} · ${label}` : name);
  const aloneClaude = view.groups.some(({ driver }) => driver === "claudeAgent")
    ? undefined
    : view.ungrouped.find(({ driver }) => driver === "claudeAgent");

  return (
    <>
      {view.groups.map((group) => (
        <GroupedSection
          key={group.id}
          title={titleOf(group.name)}
          separated
          footer={[
            m(
              settings.instanceRollover.enabled
                ? COPY.groupsDescription
                : COPY.groupsDescriptionOff,
            ),
            ...group.extraUsage.map((account) =>
              m(
                msg`Extra usage is on for ${{ account }}. At its limit, a running thread probably stays on this account and costs API prices.`,
              ),
            ),
          ].join("\n")}
        >
          {group.rows.map((row, index) => rowOf(row, index + 1))}
          {group.driver === "claudeAgent" && group.rows[0] !== undefined
            ? addRow(group.id, group.rows[0].instanceId)
            : null}
          <ActionRow
            icon="pencil"
            title={m(msg("Rename the group…"))}
            disabled={disabled}
            onPress={() =>
              void rename(m(COPY.groupName), group.name, (name) =>
                edit({ type: "rename-group", group: group.id, name }),
              )
            }
          />
        </GroupedSection>
      ))}
      {view.ungrouped.length === 0 ? null : (
        <GroupedSection
          title={titleOf(m(COPY.ungrouped))}
          separated
          footer={m(COPY.ungroupedDescription)}
        >
          {view.ungrouped.map((row) => rowOf(row, null))}
          {aloneClaude === undefined ? null : addRow("alone", aloneClaude.instanceId)}
        </GroupedSection>
      )}
    </>
  );
}

/** Looks at the folder first, says what it will do, then does it. Signing in is the next page. */
function AddAccount(props: {
  readonly environment: ProvidersEnvironment;
  readonly beside: ProviderInstanceId;
  /** With the new account when a person still has to sign in to it. */
  readonly onClose: (added: ProviderInstanceId | null) => void;
}) {
  const m = useMessages();
  const { beside } = props;
  const { environmentId, label } = props.environment;
  const [name, setName] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [look, setLook] = useState<AccountLook>(NO_LOOK);
  const [adding, setAdding] = useState(false);
  const [lookAt] = useState(() =>
    createAccountLooker({
      inspect: (input) =>
        runAtomCommand(
          appAtomRegistry,
          serverEnvironment.inspectAccount,
          { environmentId, input },
          SILENT,
        ),
      show: setLook,
    }),
  );
  const plan = look.kind === "plan" || look.kind === "looking" ? look.plan : null;
  const headline = plan === null ? undefined : planHeadline(plan);
  const warning = plan === null ? undefined : planWarning(plan);
  const add = async () => {
    if (look.kind !== "plan" || adding) return;
    setAdding(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.addAccount,
      { environmentId, input: accountInput(beside, name, look.plan.folder) },
      SILENT,
    );
    setAdding(false);
    const added = addedAccount(result, m);
    if (added === null) return;
    if ("error" in added) setLook({ kind: "error", text: added.error });
    else props.onClose(look.plan.signedIn === null ? added.instanceId : null);
  };
  return (
    <>
      <FieldRow
        label={m(COPY.name)}
        defaultValue=""
        autoFocus
        disabled={adding}
        onChange={(next) => {
          setName(next);
          lookAt(accountInput(beside, next, folder), m);
        }}
      />
      <FieldRow
        label={m(COPY.folder)}
        placeholder={name.trim() === "" ? "~/.claude_name" : proposedAccountFolder(name)}
        defaultValue=""
        verbatim
        disabled={adding || name.trim() === ""}
        onChange={(next) => {
          setFolder(next);
          lookAt(accountInput(beside, name, next), m);
        }}
      />
      {look.kind === "error" ? (
        <TextBlock tone="danger" lines={[look.text]} />
      ) : plan === null || headline === undefined ? (
        <TextBlock
          title={m(msg`New account on ${{ machine: label }}`)}
          lines={[m(look.kind === "looking" ? COPY.looking : COPY.nameFirst)]}
        />
      ) : (
        <>
          <TextBlock
            title={m(headline.title)}
            lines={[plan.folder, m(headline.text), warning === undefined ? null : m(warning)]}
          />
          <TextBlock
            title={m(sharedTitle(plan))}
            lines={sharedLines(plan).map(
              (line) => `${m(line.title)}: ${line.texts.map((text) => m(text)).join(" ")}`,
            )}
          />
          <TextBlock
            title={m(COPY.separate)}
            lines={SEPARATE_LINES.map(
              (line) => `${m(line.title)}: ${line.texts.map((text) => m(text)).join(" ")}`,
            )}
          />
        </>
      )}
      <ActionRow
        icon="info.circle"
        title={m(msg("More info"))}
        line={m(msg("We do not recommend managing multiple Claude accounts in T3 Code."))}
        onPress={() => void openUrl(MULTIPLE_ACCOUNTS_FAQ_URL)}
      />
      <ActionRow
        icon="plus"
        title={m(COPY.addAccount)}
        busyTitle={m(COPY.adding)}
        busy={adding}
        disabled={look.kind !== "plan"}
        onPress={() => void add()}
      />
      <ActionRow
        icon="xmark"
        title={m(msg("Cancel"))}
        disabled={adding}
        onPress={() => props.onClose(null)}
      />
    </>
  );
}
