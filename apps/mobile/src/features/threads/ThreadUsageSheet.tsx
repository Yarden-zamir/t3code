import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  resolveIdleCompactionWithSource,
  type IdleCompactionMode,
  type IdleCompactionSource,
} from "@t3tools/contracts/settings";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatPercent, formatTokens } from "@t3tools/shared/usageFormat";
import { collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { Progress } from "../../components/ui/Progress";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { UsageReportAccounts, UsageReportNotices } from "./ComposerUsageLimits";
import { deriveThreadDetailsIdleCompaction } from "@t3tools/client-runtime/state/context-window";
import { threadContextUsage } from "./threadUsage";

const IDLE_COMPACTION_MODE_TEXT: Record<IdleCompactionMode, string> = {
  onReturn: msg("Compacts when you return"),
  beforeCacheExpires: msg("Compacts before the cache expires"),
  off: msg("Never compacts while idle"),
};

const IDLE_COMPACTION_SOURCE_TEXT: Record<IdleCompactionSource, string | Msg> = {
  project: msg({ context: "where the idle compaction mode is set" })`from project`,
  provider: msg({ context: "where the idle compaction mode is set" })`from provider`,
  environment: msg({ context: "where the idle compaction mode is set" })`from environment`,
};

type ThreadUsageTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** The thread's agent limits, its context window and, on Claude, its prompt cache. */
export function ThreadUsageSheet({ route }: StaticScreenProps<ThreadUsageTarget>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  // Limit: the start of the minute, so the countdown can be up to 59 s off, as on web.
  const now = useNowMinuteMs();
  const { environmentId, threadId } = route.params;
  const ref = scopeThreadRef(environmentId, threadId);
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(ref));
  const structure = useAtomValue(environmentThreadDetails.quietThreadAtom(ref));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const instanceId = thread?.modelSelection.instanceId ?? null;
  const providers = serverConfig?.providers ?? [];
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  const report =
    instanceId === null
      ? null
      : collectProviderUsageLimits(
          instanceId,
          providers,
          serverConfig?.usageLimitSources ?? [],
          now,
          thread?.modelSelection.model ?? null,
        );
  const { contextWindow, promptCacheExpiresAt } = threadContextUsage(structure?.projection ?? null);
  const promptCache =
    thread && instanceId !== null && serverConfig && provider?.driver === "claudeAgent"
      ? deriveThreadDetailsIdleCompaction({
          ...resolveIdleCompactionWithSource(serverConfig.settings, thread.projectId, instanceId),
          promptCacheExpiresAt,
          usedTokens: contextWindow?.usedTokens ?? null,
          idle: !isThreadWorking(thread),
          now,
        })
      : null;
  // Older servers leave the token breakdown out.
  const { inputTokens = null, cachedInputTokens = null, outputTokens = null } = contextWindow ?? {};
  const maxTokens =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? contextWindow.maxTokens
      : null;
  const usedShare =
    maxTokens !== null && contextWindow?.usedPercentage != null
      ? Math.max(0, Math.min(100, contextWindow.usedPercentage)) / 100
      : null;

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Usage`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-6 px-4 pt-2"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          <ListSection title={gt`Usage limits`}>
            {report === null ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">
                <T>This agent reports no usage limits.</T>
              </Text>
            ) : (
              <>
                <UsageReportAccounts report={report} environmentId={environmentId} now={now} />
                <UsageReportNotices report={report} />
              </>
            )}
          </ListSection>
          <ListSection title={gt`Context window`}>
            {contextWindow === null ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">
                <T>No context usage reported yet.</T>
              </Text>
            ) : (
              <View className="gap-2 px-4 py-3">
                <UsageValue
                  label={gt({ context: "context window row label" })`Context`}
                  value={
                    maxTokens === null
                      ? formatTokens(contextWindow.usedTokens, locale)
                      : `${formatTokens(contextWindow.usedTokens, locale)} / ${formatTokens(maxTokens, locale)}`
                  }
                  detail={
                    usedShare === null
                      ? undefined
                      : gt`${{ used: formatPercent(usedShare, 0, locale) }} used`
                  }
                />
                {usedShare === null ? null : (
                  <Progress
                    value={usedShare}
                    label={gt`Context: ${{ used: formatPercent(usedShare, 0, locale) }} used`}
                  />
                )}
                {inputTokens === null ? null : (
                  <Text className="text-xs text-foreground-muted">
                    {cachedInputTokens !== null && cachedInputTokens > 0
                      ? gt`Input: ${{ tokens: formatTokens(inputTokens, locale) }}, ${{ cached: formatTokens(cachedInputTokens, locale) }} cached`
                      : gt`Input: ${{ tokens: formatTokens(inputTokens, locale) }}`}
                  </Text>
                )}
                {outputTokens === null ? null : (
                  <Text className="text-xs text-foreground-muted">
                    {gt`Output: ${{ tokens: formatTokens(outputTokens, locale) }}`}
                  </Text>
                )}
              </View>
            )}
          </ListSection>
          {promptCache === null ? null : (
            <ListSection title={gt`Prompt cache`}>
              <View className="gap-2 px-4 py-3">
                <UsageValue
                  label={gt({ context: "prompt cache row label" })`Cache`}
                  value={
                    promptCache.cache?.kind === "warm"
                      ? gt`Expires in ${{ duration: formatDuration(promptCache.cache.expiresAt - now, m) }}`
                      : promptCache.cache?.kind === "expired"
                        ? gt({ context: "prompt cache state" })`Expired`
                        : gt({ context: "prompt cache state" })`Unknown`
                  }
                />
                <Text className="text-xs text-foreground-muted">
                  {gt`${{ mode: m(IDLE_COMPACTION_MODE_TEXT[promptCache.mode]) }}, ${{ source: m(IDLE_COMPACTION_SOURCE_TEXT[promptCache.source]) }}`}
                </Text>
                {promptCache.compactsAt === null ? null : (
                  <Text className="text-xs text-foreground-muted">
                    {gt`Compacts in ${{ duration: formatDuration(promptCache.compactsAt - now, m) }}`}
                  </Text>
                )}
              </View>
            </ListSection>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function UsageValue(props: {
  readonly label: string;
  readonly value: string;
  readonly detail?: string | undefined;
}) {
  return (
    <View accessible className="flex-row items-baseline gap-3">
      <Text className="text-base text-foreground">{props.label}</Text>
      <View className="flex-1" />
      {props.detail ? (
        <Text className="text-sm tabular-nums text-foreground-muted">{props.detail}</Text>
      ) : null}
      <Text className="text-base tabular-nums text-foreground">{props.value}</Text>
    </View>
  );
}
