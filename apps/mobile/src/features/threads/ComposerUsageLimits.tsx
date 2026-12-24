import { providerClients } from "@t3tools/client-runtime/provider-clients";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UsageLimitsReport } from "@t3tools/contracts/providerUsageLimits";
import { T, useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { AccountLimits, ResetCredits } from "../usage/UsageLimitsSection";

export function ComposerUsageLimits({
  report,
  environmentId,
  maxHeight,
  onClose,
}: {
  readonly report: UsageLimitsReport;
  readonly environmentId: EnvironmentId;
  readonly maxHeight: number;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const close = (
    <Pressable
      accessibilityLabel={gt`Dismiss usage limits`}
      accessibilityRole="button"
      hitSlop={12}
      onPress={onClose}
      className="-me-1 p-1 active:opacity-60"
    >
      <SymbolView name="xmark" size={14} tintColorClassName="accent-icon-muted" type="monochrome" />
    </Pressable>
  );
  return (
    <View className="overflow-hidden rounded-[20px] border-continuous bg-card">
      <ScrollView bounces={false} showsVerticalScrollIndicator={false} style={{ maxHeight }}>
        <UsageReportAccounts
          report={report}
          environmentId={environmentId}
          now={Date.parse(report.createdAt)}
          trailing={close}
        />
        {report.accounts.length === 0 ? (
          <View className="flex-row items-center gap-3 px-4 pt-3">
            <Text className="min-w-0 flex-1 text-base text-foreground">
              <T>Usage limits</T>
            </Text>
            {close}
          </View>
        ) : null}
        <UsageReportNotices report={report} />
      </ScrollView>
    </View>
  );
}

/** Each account of a usage report with its limit windows and reset credits. */
export function UsageReportAccounts({
  report,
  environmentId,
  now,
  trailing,
}: {
  readonly report: UsageLimitsReport;
  readonly environmentId: EnvironmentId;
  readonly now: number;
  /** Shown beside the first account's name. */
  readonly trailing?: ReactNode;
}) {
  return report.accounts.map((account, index) => {
    const resetCreditInput =
      account.resetCreditInput ??
      (account.instanceId ? { instanceId: account.instanceId } : undefined);
    const driverLabel = providerClients.get(account.driver)?.label ?? account.driver;
    return (
      <AccountLimits
        key={account.id}
        dense
        first={index === 0}
        driver={account.driver}
        accentColor={account.accentColor}
        label={driverLabel}
        instanceLabel={
          account.instanceId
            ? account.displayName?.trim() ||
              (String(account.instanceId) !== String(account.driver)
                ? account.instanceId
                : driverLabel)
            : account.label
        }
        detail={account.plan}
        limits={account.limits}
        now={now}
        trailing={index === 0 ? trailing : undefined}
        footer={
          resetCreditInput && account.limits.resetCredits ? (
            <ResetCredits
              dense
              environmentId={environmentId}
              input={resetCreditInput}
              credits={account.limits.resetCredits}
              now={now}
            />
          ) : undefined
        }
      />
    );
  });
}

export function UsageReportNotices({ report }: { readonly report: UsageLimitsReport }) {
  return report.notices.map((notice) => (
    <Text
      key={notice}
      className={
        report.accounts.length === 0
          ? "px-4 py-3 text-xs text-foreground-muted"
          : "border-t border-border-subtle px-4 py-3 text-xs text-foreground-muted"
      }
    >
      {notice}
    </Text>
  ));
}
