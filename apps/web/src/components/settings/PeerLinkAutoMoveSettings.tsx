import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type PeerLinkSummary,
} from "@t3tools/contracts";
import {
  peerLinkAutoMovePatch,
  peerLinkAutoMoveSwitch,
} from "@t3tools/client-runtime/fork/peerLinkAutoMove";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { getMessages, useGT, useMessages } from "gt-react";
import { useContext, useId, useState } from "react";

import { useServerConfigs } from "../../state/entities";
import { usePrimaryEnvironment } from "../../state/environments";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ForkLinkedEnvironmentRowContext } from "./forkLinkedEnvironmentRowContext";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SettingsInertControl, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/**
 * Fork: `peerLinkAutoMove`. In a row of Linked environments it is that link's switch; on the
 * Fork page it lists the links of each environment in scope.
 */
export function PeerLinkAutoMoveSettingsRow() {
  const row = useContext(ForkLinkedEnvironmentRowContext);
  return row === null ? <PeerLinkAutoMoveOverview /> : <PeerLinkAutoMoveSwitch {...row} />;
}

function PeerLinkAutoMoveOverview() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const scope = useOptionalSettingsScope();
  const primary = usePrimaryEnvironment();
  const hosts =
    scope?.connectedEnvironments ??
    (primary === null ? [] : [{ environmentId: primary.environmentId, label: primary.label }]);
  return (
    <SettingsRow
      {...searchableSetting("peer-link-auto-move")}
      description={gt`Agents in Full access move threads to a linked environment without asking. Only over a full-access link, and only to the environments turned on here.`}
    >
      {hosts.map((host) => (
        <PeerLinkAutoMoveLinks
          key={host.environmentId}
          environmentId={host.environmentId}
          label={hosts.length > 1 ? host.label : null}
        />
      ))}
    </SettingsRow>
  );
}

function PeerLinkAutoMoveLinks({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
}) {
  const gt = useGT();
  const links = useEnvironmentQuery(
    peerLinkEnvironment.list({ environmentId, input: {} }),
    useMessages(),
  );
  const listed = links.data?.links ?? [];
  return (
    <div className="space-y-1.5 pt-2">
      {label === null ? null : (
        <p className="text-xs font-medium text-foreground" dir={textDirection(label)}>
          {label}
        </p>
      )}
      {links.error ? (
        <p className="text-xs text-muted-foreground">{links.error}</p>
      ) : !links.data ? (
        <p className="text-xs text-muted-foreground" role="status">
          {gt`Loading linked environments…`}
        </p>
      ) : listed.length === 0 ? (
        <p className="text-xs text-muted-foreground">{gt`No linked environments`}</p>
      ) : (
        listed.map((link) => (
          <PeerLinkAutoMoveSwitch
            key={link.environmentId}
            environmentId={environmentId}
            link={link}
            named
          />
        ))
      )}
    </div>
  );
}

function PeerLinkAutoMoveSwitch({
  environmentId,
  link,
  named = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
  /** Lists the link's name, where no row around the switch names it. */
  readonly named?: boolean;
}) {
  const gt = useGT();
  const id = useId();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useServerConfigs().get(environmentId)?.managedPolicy;
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "peer link auto-move",
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  // A failed save, turning access off above all, must not pass unnoticed.
  const save = async (on: boolean) => {
    setSaving(true);
    const result = await update({
      environmentId,
      input: { patch: peerLinkAutoMovePatch(link.environmentId, on) },
    });
    setSaving(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: on
        ? gt`Could not turn on auto-move to ${{ label: link.label }}`
        : gt`Could not turn off auto-move to ${{ label: link.label }}`,
      description: atomCommandFailureMessage(result, await getMessages()),
    });
  };
  const fullAccess = link.access === "full-access";
  const { checked, lock } = peerLinkAutoMoveSwitch({ link, settings, policy, canWrite });
  const belowFullAccess = gt`Needs a full-access link. Change its access on the kitshn map to turn this on.`;
  const reason =
    lock === null
      ? undefined
      : lock.kind === "managed"
        ? gt`Managed by ${{ organization: lock.organization }}.`
        : lock.kind === "access"
          ? belowFullAccess
          : gt`This connection lacks permission to change settings here.`;
  const control = (
    <Switch
      id={id}
      checked={checked}
      disabled={saving}
      onCheckedChange={(on) => void save(on)}
      aria-label={gt`Agents move threads to ${{ label: link.label }} without asking`}
    />
  );
  return (
    <div className="flex items-center gap-2" data-slot="peer-link-auto-move">
      {reason === undefined ? (
        control
      ) : (
        <SettingsInertControl reason={reason}>{control}</SettingsInertControl>
      )}
      <label htmlFor={id} className="min-w-0 text-xs text-muted-foreground">
        {named ? (
          <span className="font-medium text-foreground" dir={textDirection(link.label)}>
            {link.label}
            {" · "}
          </span>
        ) : null}
        {fullAccess ? gt`Agents move threads here without asking` : belowFullAccess}
      </label>
    </div>
  );
}
