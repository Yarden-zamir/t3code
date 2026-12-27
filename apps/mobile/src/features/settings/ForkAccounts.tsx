import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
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
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { stickyComposerModelSelectionAtom } from "../../state/use-composer-drafts";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { pushSettingsPage } from "./settings-navigation";

type Capability = "fastWorktreeCheckout" | "deleteOldToolCalls" | "threadGroups";
/** Fork: the capabilities that a Labs switch of `ThreadSettingsSections` can ask for. */
export type MachineBetaCapability = Capability | "nestedSideChats";

/** This page shows its failures itself. */
const SILENT = { reportFailure: false, reportDefect: false } as const;

const TONE_ICONS = {
  ready: "checkmark.circle",
  waiting: "clock",
  attention: "exclamationmark.triangle",
  muted: "slash.circle",
} as const;

/** Fork: in Settings > Threads, where the switch was, a way to the page that has it now. */
export function LinkRow() {
  const m = useMessages();
  const navigation = useNavigation();
  return (
    <ListActionRow
      icon="arrow.left.arrow.right"
      label={m(COPY.switch)}
      description={m(COPY.linkDescription)}
      onPress={() => pushSettingsPage(navigation, "SettingsProviderAccounts")}
    />
  );
}

/** Fork: the accounts of each selected machine and their groups, at the top of Providers. */
export function Accounts(props: { readonly online: ReadonlyArray<ProvidersEnvironment> }) {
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
      <SettingsSection title={m(COPY.title)}>
        <SettingsSwitchRow
          icon="arrow.left.arrow.right"
          label={m(COPY.switch)}
          subtitle={m(COPY.switchDescription)}
          value={rolloverSwitchValue(machines.map(({ config }) => config))}
          disabled={locked}
          onValueChange={(enabled) => {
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
      </SettingsSection>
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
  const gt = useGT();
  const locale = useLocale();
  const navigation = useNavigation();
  const now = useNowMinuteMs();
  const { environment, config, labelled } = props;
  const { environmentId, label, providers } = environment;
  const { settings } = config;
  const sharing = useAtomValue(serverEnvironment.accountsSharing({ environmentId, input: {} }));
  const lastUsed = useAtomValue(stickyComposerModelSelectionAtom);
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
      lastUsed,
      now,
    }),
    now,
    timeOf: (iso) => resetTimeText(iso, now, locale),
    os: config.environment.platform.os,
  });
  const run = async (call: Promise<AtomCommandResult<unknown, unknown>>) => {
    const result = await call;
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(gt`The accounts did not change`, accountFailureText(result, m));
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
    pushSettingsPage(navigation, "SettingsProvider", { environmentId, instanceId });
  const rename = (title: string, name: string, onName: (name: string) => void) =>
    void Dialog.prompt({
      title,
      initialValue: name,
      confirmText: gt`Save`,
      onConfirm: (next) => {
        if (next.trim() !== "" && next.trim() !== name) onName(next.trim());
      },
    });

  const act = (row: AccountRow, action: AccountAction) => {
    const { instanceId, name } = row;
    if (action.edit !== undefined) return edit(action.edit);
    if (action.id === "rename")
      return rename(m(COPY.accountName), name, (next) =>
        edit({ type: "rename", instanceId, name: next }),
      );
    const question = accountQuestion(action.id, row, label);
    // Signing in and every other setting of an account are on its own page.
    if (question === undefined) return openAccount(instanceId);
    const target = { environmentId, input: { instanceId } };
    void Dialog.confirm({
      title: m(question.title),
      message: m(question.message),
      confirmText: m(question.confirm),
      destructive: action.destructive === true,
      onConfirm: () =>
        void run(
          action.id === "share"
            ? runAtomCommand(appAtomRegistry, serverEnvironment.shareAccount, target, SILENT)
            : action.id === "sign-out"
              ? runAtomCommand(
                  appAtomRegistry,
                  serverEnvironment.logoutProviderAuth,
                  target,
                  SILENT,
                )
              : runAtomCommand(
                  appAtomRegistry,
                  serverEnvironment.mutateProviderInstance,
                  {
                    environmentId,
                    input: {
                      patch: {},
                      providerInstanceMutation: { operation: "remove", instanceId },
                    },
                  },
                  SILENT,
                ),
        ),
    });
  };
  const rowOf = (row: AccountRow, position: number | null) => {
    const signIn: ReadonlyArray<AccountAction> =
      row.button === "sign-in" ? [{ id: "sign-in", title: COPY.signIn }] : [];
    const actions = [...signIn, ...row.actions];
    const description = `${m(row.status)} · ${m(row.hint)}`;
    const title = position === null ? row.name : `${position}. ${row.name}`;
    return (
      <Menu
        key={row.instanceId}
        actions={actions.map(({ id, title, destructive }) => ({
          id,
          title: m(title),
          ...(destructive ? { attributes: { destructive } } : {}),
        }))}
        onPressAction={({ nativeEvent }) => {
          const action = actions.find(({ id }) => id === nativeEvent.event);
          if (action) act(row, action);
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${description}`}
          disabled={disabled}
          className="active:opacity-70"
        >
          <ListRowLayout icon={TONE_ICONS[row.tone]} label={title} description={description} />
        </Pressable>
      </Menu>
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
      <ListActionRow
        key="add"
        icon="plus"
        label={m(COPY.addAccount)}
        disabled={disabled}
        onPress={() => setAddingTo(key)}
      />
    );
  const titleOf = (name: string) => (labelled ? `${name} · ${label}` : name);
  const hasClaudeGroup = view.groups.some(({ driver }) => driver === "claudeAgent");
  const aloneClaude = hasClaudeGroup
    ? undefined
    : view.ungrouped.find(({ driver }) => driver === "claudeAgent");

  return (
    <>
      {view.groups.map((group) => (
        <SettingsSection
          key={group.id}
          title={titleOf(group.name)}
          separated
          footer={[
            m(
              settings.instanceRollover.enabled
                ? COPY.groupsDescription
                : COPY.groupsDescriptionOff,
            ),
            ...group.extraUsage.map(
              (account) =>
                gt`Extra usage is on for ${{ account }}. At its limit, a running thread probably stays on this account and costs API prices.`,
            ),
          ].join("\n")}
        >
          {group.rows.map((row, index) => rowOf(row, index + 1))}
          {group.driver === "claudeAgent" && group.rows[0] !== undefined
            ? addRow(group.id, group.rows[0].instanceId)
            : null}
          <ListActionRow
            icon="pencil"
            label={gt`Rename the group…`}
            disabled={disabled}
            onPress={() =>
              rename(m(COPY.groupName), group.name, (name) =>
                edit({ type: "rename-group", group: group.id, name }),
              )
            }
          />
        </SettingsSection>
      ))}
      {view.ungrouped.length === 0 ? null : (
        <SettingsSection
          title={titleOf(m(COPY.ungrouped))}
          separated
          footer={m(COPY.ungroupedDescription)}
        >
          {view.ungrouped.map((row) => rowOf(row, null))}
          {aloneClaude === undefined ? null : addRow("alone", aloneClaude.instanceId)}
        </SettingsSection>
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
  const gt = useGT();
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
      <ListInputRow
        label={m(COPY.name)}
        value={name}
        autoFocus
        disabled={adding}
        onChangeText={(next) => {
          setName(next);
          lookAt(accountInput(beside, next, folder), m);
        }}
      />
      <ListInputRow
        label={m(COPY.folder)}
        value={folder ?? (name.trim() === "" ? "" : proposedAccountFolder(name))}
        placeholder="~/.claude_name"
        keyboard="verbatim"
        disabled={adding || name.trim() === ""}
        onChangeText={(next) => {
          setFolder(next);
          lookAt(accountInput(beside, name, next), m);
        }}
      />
      {look.kind === "error" ? (
        <ListRowLayout icon="exclamationmark.triangle" label={look.text} tone="danger" />
      ) : plan === null || headline === undefined ? (
        <ListRowLayout
          icon="folder"
          label={gt`New account on ${{ machine: label }}`}
          description={m(look.kind === "looking" ? COPY.looking : COPY.nameFirst)}
        />
      ) : (
        <>
          <ListRowLayout
            icon={plan.signedIn === null ? "folder" : "checkmark.circle"}
            label={m(headline.title)}
            description={m(headline.text)}
          />
          {warning === undefined ? null : (
            <ListRowLayout icon="exclamationmark.triangle" label={m(warning)} />
          )}
          <ListRowLayout
            icon="link"
            label={m(sharedTitle(plan))}
            description={sharedLines(plan)
              .map((line) => `${m(line.title)}: ${line.texts.map((text) => m(text)).join(" ")}`)
              .join("\n")}
          />
          <ListRowLayout
            icon="lock"
            label={m(COPY.separate)}
            description={SEPARATE_LINES.map(
              (line) => `${m(line.title)}: ${line.texts.map((text) => m(text)).join(" ")}`,
            ).join("\n")}
          />
        </>
      )}
      <ListActionRow
        icon="info.circle"
        label={gt`We do not recommend managing multiple Claude accounts in T3 Code.`}
        description={gt`More info`}
        onPress={() => void tryOpenExternalUrl(MULTIPLE_ACCOUNTS_FAQ_URL)}
      />
      <ListActionRow
        icon="plus"
        label={m(adding ? COPY.adding : COPY.addAccount)}
        loading={adding}
        disabled={look.kind !== "plan"}
        onPress={() => void add()}
      />
      <ListActionRow
        icon="xmark"
        label={gt`Cancel`}
        disabled={adding}
        onPress={() => props.onClose(null)}
      />
    </>
  );
}
