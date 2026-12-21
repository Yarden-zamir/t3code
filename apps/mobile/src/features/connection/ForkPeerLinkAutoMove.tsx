import {
  peerLinkAutoMovePatch,
  peerLinkAutoMoveSwitch,
} from "@t3tools/client-runtime/fork/peerLinkAutoMove";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type PeerLinkSummary,
} from "@t3tools/contracts";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * Fork: a linked environment's auto-move switch (`peerLinkAutoMove`), as on web: agents in Full
 * access here move threads to it without asking. Only a full-access link can turn it on.
 */
export function ForkPeerLinkAutoMove(props: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
}) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(props.environmentId);
  const canWrite = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const m = useMessages();
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "peer link auto-move",
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ title: string; detail: string } | null>(null);
  // A failed save, turning access off above all, must not pass unnoticed.
  const save = async (on: boolean) => {
    setSaving(true);
    setFailure(null);
    const result = await update({
      environmentId: props.environmentId,
      input: { patch: peerLinkAutoMovePatch(props.link.environmentId, on) },
    });
    setSaving(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    setFailure({
      title: on
        ? gt`Could not turn on auto-move to ${{ label: props.link.label }}`
        : gt`Could not turn off auto-move to ${{ label: props.link.label }}`,
      detail: atomCommandFailureMessage(result, m),
    });
  };
  const { checked, lock } = peerLinkAutoMoveSwitch({
    link: props.link,
    settings: config?.settings,
    policy: config?.managedPolicy,
    canWrite,
  });
  const label = gt`Agents move threads here without asking`;
  const reason =
    lock === null
      ? null
      : lock.kind === "managed"
        ? gt`Managed by ${{ organization: lock.organization }}.`
        : lock.kind === "access"
          ? gt`Needs a full-access link. Change its access on the kitshn map to turn this on.`
          : gt`This connection lacks permission to change settings here.`;
  return (
    <View className="mt-2 flex-row items-center gap-3">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm text-foreground">{label}</Text>
        {reason === null ? null : <Text className="text-xs text-foreground-muted">{reason}</Text>}
        {failure === null ? null : (
          <Text accessibilityRole="alert" className="text-xs text-danger-foreground">
            {failure.title}: {failure.detail}
          </Text>
        )}
      </View>
      <ThemedSwitch
        accessibilityLabel={gt`Agents move threads to ${{ label: props.link.label }} without asking`}
        accessibilityHint={reason ?? undefined}
        disabled={lock !== null || saving}
        value={checked}
        onValueChange={(on) => void save(on)}
      />
    </View>
  );
}
