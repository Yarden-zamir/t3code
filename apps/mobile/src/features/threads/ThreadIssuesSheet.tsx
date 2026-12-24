import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { threadIssueKeyOf, type ThreadIssueLink } from "@t3tools/contracts/issue";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { issueEnvironment } from "../../state/issues";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { issueStatus } from "../issues/issuePresentation";
import {
  linkedIssueOpenTarget,
  linkedIssueReadMode,
  linkedIssueWatchInput,
} from "./threadIssueList";

type ThreadIssuesTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** Every issue linked to a thread, each with its watch. */
export function ThreadIssuesSheet({ route }: StaticScreenProps<ThreadIssuesTarget>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = route.params;
  const thread = useAtomValue(
    environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
  );
  const capabilities = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment
    .capabilities;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const connected = useRemoteEnvironmentRuntime(environmentId)?.connectionState === "connected";
  const watch = useAtomCommand(threadEnvironment.watchIssue, { reportFailure: false });
  const links = thread?.issues ?? [];
  const watchingCount = links.filter((link) => link.watch !== undefined).length;

  const setWatching = async (link: ThreadIssueLink, watching: boolean) => {
    const result = await watch({
      environmentId,
      input: linkedIssueWatchInput(threadId, link, watching),
    });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(
      watching ? gt`Couldn't watch this issue` : gt`Couldn't stop watching this issue`,
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
    );
  };

  const open = (link: ThreadIssueLink) => {
    const target = linkedIssueOpenTarget(environmentId, link, capabilities?.issues === true);
    if (target.kind === "issue") {
      // The issue replaces the leaf sheet so workspace back navigation still works.
      navigation.dispatch(StackActions.replace("Issue", target.params));
      return;
    }
    void tryOpenWebLink(target.url).then((opened) => {
      if (!opened) Dialog.alert(gt`Unable to open issue`, gt`The issue could not be opened.`);
    });
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Linked issues`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            paddingBottom: Math.max(insets.bottom, 18) + 18,
            paddingHorizontal: 8,
          }}
        >
          {links.length === 0 ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">
              <T>No linked issues.</T>
            </Text>
          ) : (
            <Text className="px-4 pt-2 pb-1 text-xs text-foreground-muted">
              {gt`${{ linked: links.length }} linked · ${{ watching: watchingCount }} watching`}
            </Text>
          )}
          {links.map((link, index) => (
            <LinkedIssueRow
              key={threadIssueKeyOf(link)}
              environmentId={environmentId}
              link={link}
              readMode={linkedIssueReadMode(capabilities, link)}
              separator={index < links.length - 1}
              canWatch={canOperate && connected}
              onOpen={open}
              onSetWatching={setWatching}
            />
          ))}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function LinkedIssueRow(props: {
  readonly environmentId: EnvironmentId;
  readonly link: ThreadIssueLink;
  readonly readMode: "summary" | "detail" | null;
  readonly separator: boolean;
  readonly canWatch: boolean;
  readonly onOpen: (link: ThreadIssueLink) => void;
  readonly onSetWatching: (link: ThreadIssueLink, watching: boolean) => Promise<void>;
}) {
  const gt = useGT();
  const { link } = props;
  const ref = {
    environmentId: props.environmentId,
    input: {
      projectId: link.projectId,
      tracker: link.tracker,
      host: link.host,
      scope: link.scope,
      key: link.key,
    },
  };
  const detail = useEnvironmentQuery(
    props.readMode === null
      ? null
      : props.readMode === "summary"
        ? issueEnvironment.summary(ref)
        : issueEnvironment.detail(ref),
  ).data;
  const status = detail ? issueStatus(detail.state) : null;
  const title = detail?.title ?? link.title;
  const watching = link.watch !== undefined;
  return (
    <View className="flex-row items-center rounded-xl">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          gt`Issue ${{ key: link.displayKey }}: ${{ title }}`,
          status?.label,
          watching ? gt`watching` : undefined,
        ]
          .filter(Boolean)
          .join(", ")}
        onPress={() => props.onOpen(link)}
        className="min-w-0 flex-1 flex-row gap-3 rounded-xl pl-4 active:bg-row-hover"
      >
        <View className="self-start pt-2.5">
          <SymbolView
            name={status?.icon ?? "git.issue"}
            size={20}
            tintColorClassName={status?.tint ?? "accent-icon-muted"}
          />
        </View>
        <View
          className={cn(
            "min-w-0 flex-1 gap-1 py-2.5",
            props.separator && "border-b border-border-subtle",
          )}
        >
          <View className="flex-row items-center gap-1.5">
            <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
              {link.scope}
            </Text>
            <Text className="shrink-0 text-xs text-foreground-tertiary">{link.displayKey}</Text>
            <View className="flex-1" />
            <Text className="text-2xs tabular-nums text-foreground-tertiary">
              <RelativeTime timestamp={detail?.updatedAt ?? link.linkedAt} />
            </Text>
          </View>
          <Text
            className="text-base leading-5 font-t3-medium text-foreground"
            numberOfLines={2}
            ellipsizeMode="tail"
          >
            {title}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          watching
            ? gt`Stop watching ${{ key: link.displayKey }}`
            : gt`Watch ${{ key: link.displayKey }}`
        }
        accessibilityHint={
          watching
            ? gt`The agent wakes when the status, assignees, comments or child issues change.`
            : gt`Wakes the agent when this issue changes.`
        }
        accessibilityState={{ disabled: !props.canWatch, selected: watching }}
        disabled={!props.canWatch}
        onPress={() => void props.onSetWatching(link, !watching)}
        className={cn(
          "size-[44px] items-center justify-center active:opacity-60 android:size-[48px]",
          !props.canWatch && "opacity-40",
        )}
      >
        <SymbolView
          name={watching ? "eye" : "eye.slash"}
          size={17}
          tintColorClassName={watching ? "accent-foreground" : "accent-icon-subtle"}
        />
      </Pressable>
    </View>
  );
}
