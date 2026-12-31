import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  existingTerminalWorktrees,
  type ExistingWorktree,
  REPOSITORY_DEFAULTS_BASE,
  resolveTerminalShell,
  TERMINAL_REPORTING_SHELLS,
  terminalShellOptions,
  terminalThreadCreateInput,
} from "@t3tools/client-runtime/state/fork-terminal-thread-creation";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { type ComponentType, useEffect, useEffectEvent, useState } from "react";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { openForkThread } from "../../navigation/forkThreadLink.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { type NewChatDraft, newChatDraftAtom, updateNewChat } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { chooseOption, dismissKeyboard } from "../../ui/uikit.ts";
import { WorktreeSetupCard } from "../thread/WorktreeSetupCard.tsx";
import { useNewChatContext } from "./newChatContext.ts";

/** The server setting `terminalThreads` is on, and the grants allow a new thread and a terminal. */
function useTerminalThreadsAvailable(environmentId: EnvironmentId | null): boolean {
  const enabled = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.settings.terminalThreads === true,
  );
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  return enabled && canOperate && canCreate;
}

/** Fork: "Terminal" beside the new thread's workspace controls. Absent while the setting is off. */
export function ForkNewTerminalControl(props: {
  readonly environmentId: EnvironmentId | null;
  readonly control: ComponentType<{
    readonly icon: string;
    readonly label: string;
    readonly onPress: () => void;
  }>;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  if (!useTerminalThreadsAvailable(props.environmentId)) return null;
  const Control = props.control;
  return (
    <Control
      icon="terminal"
      label={m(msg({ context: "screen title" })`Terminal`)}
      onPress={() => {
        dismissKeyboard();
        navigation.push("ForkNewTerminal", undefined);
      }}
    />
  );
}

type Creation =
  | { readonly phase: "idle" }
  | { readonly phase: "preparing" }
  | { readonly phase: "creating" }
  /** The thread exists; its row has to reach this app before it can open as a terminal. */
  | { readonly phase: "opening" }
  | { readonly phase: "failed"; readonly message: string };

const NO_SETUP = Atom.make(AsyncResult.initial<never, never>());
const NO_THREAD = Atom.make(null);
const NO_PERMISSION = Atom.make(false);

function failed(result: AtomCommandResult<unknown, unknown>, fallback: string): Creation {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return { phase: "idle" };
  return {
    phase: "failed",
    message: errorDisplayMessage(squashAtomCommandFailure(result), mNow) ?? fallback,
  };
}

type Shell = ReturnType<typeof terminalShellOptions>[number];

/** What to know before choosing a shell: a missing program, or one that reports no results. */
function shellNote(shell: Shell, m: MessageResolver): string {
  return [
    ...(shell.isDefault ? [m(msg({ context: "the default shell" })`Default`)] : []),
    ...(shell.unavailableReason !== undefined
      ? [m(msg`Not found: ${{ reason: shell.unavailableReason }}`)]
      : TERMINAL_REPORTING_SHELLS.has(shell.slug)
        ? []
        : [m(msg("Types only, no results"))]),
    ...(shell.subProvider === undefined ? [] : [shell.subProvider]),
  ].join(" · ");
}

function NewTerminal(props: { readonly draft: NewChatDraft }) {
  const { draft } = props;
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const bottom = useBottomInset();
  const insets = useSafeArea("left", "right");
  const sides = { paddingLeft: insets.left + 16, paddingRight: insets.right + 16 };
  const context = useNewChatContext(draft);
  const { environmentId, project } = context;
  const available = useTerminalThreadsAvailable(environmentId);
  const shells = terminalShellOptions(context.config?.providers ?? []);
  const [wantedShell, setWantedShell] = useState<string | null>(null);
  const shell = resolveTerminalShell(shells, wantedShell);
  const shown = shells.find((option) => option.slug === shell);
  // Limit: the worktrees come from the first 100 branches that the new thread reads.
  const refs = context.branchList?.refs ?? [];
  const workspaceRoot = project?.workspaceRoot ?? null;
  const worktrees = workspaceRoot === null ? [] : existingTerminalWorktrees(refs, workspaceRoot);
  // A folder belongs to its project: another machine can have the same path.
  const scope = `${environmentId}:${project?.id}`;
  const [chosenWorktree, setChosenWorktree] = useState<{
    readonly scope: string;
    readonly worktreePath: string;
  } | null>(null);
  const worktree = worktrees.find(
    (one) => chosenWorktree?.scope === scope && one.worktreePath === chosenWorktree.worktreePath,
  );
  const newWorktree = worktree === undefined && context.workspaceMode === "worktree";
  const canPrepare = useAtomValue(
    environmentId === null
      ? NO_PERMISSION
      : vcsEnvironment.prepareDraftWorktree.permissionAtom(environmentId),
  );
  const baseRef =
    context.branchList === null
      ? null
      : context.isGitRepo
        ? context.baseBranch
        : REPOSITORY_DEFAULTS_BASE;
  // What the user asked for. The same choices try the same thread again, others make a new one.
  const choice = JSON.stringify([
    environmentId,
    project?.id,
    shell,
    worktree?.worktreePath,
    newWorktree ? [baseRef, context.startFromOrigin] : null,
  ]);
  const [attempt, setAttempt] = useState<{
    readonly choice: string;
    readonly threadId: ThreadId;
  } | null>(null);
  const [creation, setCreation] = useState<Creation>({ phase: "idle" });
  const busy = creation.phase !== "idle" && creation.phase !== "failed";
  // A worktree whose thread did not start stays for the next try with the same choices.
  const [prepared, setPrepared] = useState<{
    readonly key: string;
    readonly folder: { readonly worktreePath: string | null; readonly branch: string | null };
  } | null>(null);
  const setup = AsyncResult.getOrElse(
    useAtomValue(
      environmentId !== null && attempt !== null && creation.phase === "preparing"
        ? vcsEnvironment.worktreeSetup({ environmentId, input: { threadId: attempt.threadId } })
        : NO_SETUP,
    ),
    () => null,
  );

  const created = useAtomValue(
    // A lost answer reads as a failure, so a thread that did start still opens.
    environmentId !== null &&
      attempt !== null &&
      (creation.phase === "opening" || (creation.phase === "failed" && attempt.choice === choice))
      ? environmentThreadShells.threadShellAtom({ environmentId, threadId: attempt.threadId })
      : NO_THREAD,
  );
  const open = useEffectEvent(() => {
    // The thread takes the place of the new thread, whose prompt stays for the next one.
    if (created !== null)
      openForkThread({ environmentId: created.environmentId, threadId: created.id });
  });
  // Over a picker or another tab, it waits until the user is back.
  const arrived = useIsFocused() && created !== null;
  useEffect(() => {
    if (arrived) open();
  }, [arrived]);

  const chooseFolder = (mode: "local" | "worktree", existing: ExistingWorktree | null = null) => {
    if (busy) return;
    setChosenWorktree(existing && { scope, worktreePath: existing.worktreePath });
    updateNewChat({ workspaceMode: mode });
    setCreation({ phase: "idle" });
  };
  const chooseShell = async () => {
    const index = await chooseOption(
      m(msg({ context: "terminal program such as zsh" })`Shell`),
      shells.map((option) => ({
        title: [option.name, shellNote(option, m)].filter(Boolean).join(" · "),
        selected: option.slug === shell,
      })),
    );
    const chosen = shells[index];
    if (chosen !== undefined) setWantedShell(chosen.slug);
  };
  const start = async () => {
    if (busy || blocked !== null || environmentId === null || project === null) return;
    const threadId = attempt?.choice === choice ? attempt.threadId : ThreadId.make(randomUUID());
    setAttempt({ choice, threadId });
    let target: { readonly worktreePath: string | null; readonly branch: string | null } =
      worktree ?? { worktreePath: null, branch: context.currentBranch };
    if (newWorktree) {
      if (baseRef === null) return;
      const chosen = context.repositorySelection.strategyRepositories;
      const input = {
        projectId: project.id,
        baseRef,
        startFromOrigin: context.startFromOrigin,
        ...(chosen === undefined ? {} : { repositories: chosen }),
      };
      const key = JSON.stringify([environmentId, input]);
      if (prepared?.key === key) target = prepared.folder;
      else {
        setCreation({ phase: "preparing" });
        const result = await runAtomCommand(
          appAtomRegistry,
          vcsEnvironment.prepareDraftWorktree,
          { environmentId, input: { ...input, threadId } },
          { reportFailure: false },
        );
        if (result._tag === "Failure") {
          setCreation(failed(result, mNow(msg("The worktree could not be created."))));
          return;
        }
        target = result.value;
        setPrepared({ key, folder: result.value });
      }
    }
    setCreation({ phase: "creating" });
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.create,
      {
        environmentId,
        input: {
          ...terminalThreadCreateInput({
            threadId,
            projectId: project.id,
            shell,
            branch: target.branch,
            worktreePath: target.worktreePath,
            createdAt: new Date().toISOString(),
          }),
          creationSource: "mobile",
        },
      },
      { reportFailure: false },
    );
    setCreation(
      result._tag === "Success"
        ? { phase: "opening" }
        : failed(result, mNow(msg("The terminal thread could not be created."))),
    );
  };
  const cancelSetup = () => {
    if (environmentId === null || attempt === null) return;
    void runAtomCommand(
      appAtomRegistry,
      vcsEnvironment.cancelWorktreeSetup,
      { environmentId, input: { threadId: attempt.threadId } },
      { reportFailure: false },
    );
  };

  // Without the branches nobody knows whether a wanted worktree is possible, so the user decides.
  const branchesFailed = !context.isScratchDraft && context.branchesResult._tag === "Failure";
  const check = <Icon name="checkmark" size={16} color={theme.foreground} />;
  const blocked =
    project === null
      ? m(msg("Choose a project to start a terminal."))
      : context.config === null || context.target?.connected !== true
        ? m(msg`${{ environment: context.target?.label ?? "" }} is not connected.`)
        : !available
          ? m(msg("Terminal threads are off on this machine."))
          : shells.length === 0
            ? m(msg("Loading the shells of this machine…"))
            : !context.isScratchDraft && context.branchesResult._tag === "Initial"
              ? m(msg("Still reading the project's branches."))
              : worktree === undefined &&
                  context.wantsWorktree &&
                  (newWorktree ? !canPrepare || baseRef === null : branchesFailed)
                ? m(msg("A new worktree is not possible here. Choose another folder."))
                : null;
  const note = creation.phase === "failed" ? creation.message : blocked;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: m(msg("New terminal")) }} />
      <ScrollPage gap={20} paddingTop={16} paddingBottom={24} paddingHorizontal={16}>
        <GroupedSection>
          <GroupedRow
            icon="desktopcomputer"
            title={context.target?.label ?? m(msg("Environment"))}
            chevron
            disabled={busy}
            onPress={() => navigation.push("NewChatEnvironment", undefined)}
          />
          <GroupedRow
            icon="folder"
            title={
              context.isScratchDraft
                ? m(msg("No project"))
                : (context.projectLabel ?? m(msg("Choose project")))
            }
            chevron
            disabled={busy}
            onPress={() => navigation.push("NewChatProject", undefined)}
          />
          {available && shown !== undefined ? (
            <GroupedRow
              icon="terminal"
              title={shown.name}
              subtitle={shellNote(shown, m)}
              chevron
              disabled={busy}
              onPress={() => void chooseShell()}
            />
          ) : null}
        </GroupedSection>
        {available && project !== null && !context.isScratchDraft ? (
          <GroupedSection title={m(msg({ context: "where a terminal runs" })`Folder`)}>
            <GroupedRow
              title={m(msg("Project folder"))}
              subtitle={project.workspaceRoot}
              disabled={busy}
              accessory={worktree === undefined && !newWorktree && blocked === null ? check : null}
              onPress={() => chooseFolder("local")}
            />
            {worktrees.map((one) => (
              <GroupedRow
                key={one.worktreePath}
                title={one.branch}
                subtitle={one.worktreePath}
                disabled={busy}
                accessory={worktree?.worktreePath === one.worktreePath ? check : null}
                onPress={() => chooseFolder("local", one)}
              />
            ))}
            {context.canWorktree && (canPrepare || newWorktree) ? (
              <GroupedRow
                title={m(msg("New worktree"))}
                disabled={busy}
                accessory={newWorktree ? check : null}
                onPress={() => chooseFolder("worktree")}
              />
            ) : null}
            {newWorktree && context.isGitRepo ? (
              <GroupedRow
                icon="arrow.triangle.branch"
                title={
                  context.startFromOrigin
                    ? m(msg`From ${{ branchName: context.baseBranch ?? "" }} (remote)`)
                    : m(msg`From ${{ branchName: context.baseBranch ?? "" }}`)
                }
                chevron
                disabled={busy}
                onPress={() => navigation.push("NewChatBranch", undefined)}
              />
            ) : null}
          </GroupedSection>
        ) : null}
      </ScrollPage>
      <View layout={{ gap: 12, paddingTop: 8, paddingBottom: bottom + 12, ...sides }}>
        {setup !== null && environmentId !== null ? (
          <WorktreeSetupCard
            environmentId={environmentId}
            snapshot={setup}
            turnStarted={false}
            chipCarried={false}
            onCancel={cancelSetup}
            onWorkLocally={null}
          />
        ) : null}
        {note !== null ? (
          <Text
            fontSize={14}
            color={creation.phase === "failed" ? theme.danger : theme.muted}
            numberOfLines={0}
          >
            {note}
          </Text>
        ) : null}
        <Button
          fullWidth
          tone="primary"
          icon="terminal"
          label={
            creation.phase === "preparing"
              ? m(msg("Setting up worktree…"))
              : busy
                ? m(msg("Opening the terminal…"))
                : m(msg("Open terminal"))
          }
          disabled={busy || blocked !== null}
          onPress={() => void start()}
        />
      </View>
    </View>
  );
}

/**
 * Fork: starts a terminal thread on the machine, project and workspace of the new-thread draft. A
 * phone has no live draft shell as web has, so the shell is chosen first and the thread starts at once.
 */
export function ForkNewTerminalScreen() {
  const draft = useAtomValue(newChatDraftAtom);
  return draft === null ? null : <NewTerminal key={draft.threadId} draft={draft} />;
}
