import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type BackgroundNetworkOverrides,
  backgroundNetworkPolicyBlock,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  backgroundNetworkControlSettings,
  pendingBackgroundNetworkOverrides,
} from "@t3tools/client-runtime/fork/backgroundNetwork";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { PRIVACY_POLICY_URL } from "../../legalLinks";
import { useManagedPolicy } from "../../state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { BackgroundNetworkContactRows } from "../settings/BackgroundNetworkSettings";

/**
 * Fork: the Welcome band with one switch per kind of background contact, preselected with the
 * recommended defaults. Each switch saves at once, like Settings > Connections.
 */
export function ForkWelcomeBackgroundContact({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const policy = useManagedPolicy(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [written, setWritten] = useState<BackgroundNetworkOverrides | null>(null);
  const controlled = backgroundNetworkControlSettings(config);
  if (controlled === null) return null;
  const overrides = pendingBackgroundNetworkOverrides(
    controlled.backgroundNetworkOverrides,
    written,
  );
  // The server's settings show the last write, so later changes come from the server again.
  if (written !== null && overrides !== written) setWritten(null);
  const settings = { ...controlled, backgroundNetworkOverrides: overrides };

  return (
    <section
      aria-label={gt`Background contact`}
      className="grid gap-x-10 border-b border-border/60 py-4 sm:grid-cols-[6rem_minmax(0,1fr)]"
    >
      <h2 className="self-start text-sm leading-10 text-muted-foreground">{gt({
        context: "Welcome page section about background network contact",
      })`Network`}</h2>
      <div className="min-w-0">
        <p className="pt-2.5 pb-1 text-xs text-muted-foreground sm:px-4">
          <T>
            What T3 Code contacts on its own. Change it later in Settings &gt; Environments. See the{" "}
            <a
              className="underline decoration-current/40 underline-offset-2 hover:text-foreground"
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noreferrer noopener"
            >
              privacy policy
            </a>
            .
          </T>
        </p>
        <div className="-mx-3 sm:mx-0">
          <BackgroundNetworkContactRows
            settings={settings}
            blockingOrganization={(contact) => backgroundNetworkPolicyBlock(policy, contact)}
            disabled={!canWrite}
            onChange={(backgroundNetworkOverrides) => {
              setWritten(backgroundNetworkOverrides);
              updateSettings({ backgroundNetworkOverrides }, { onFailed: () => setWritten(null) });
            }}
          />
        </div>
      </div>
    </section>
  );
}
