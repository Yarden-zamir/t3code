import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { backgroundNetworkPolicyBlock } from "@t3tools/contracts/forkSettings";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { backgroundNetworkControlSettings } from "@t3tools/client-runtime/fork/backgroundNetwork";
import { T, useGT } from "gt-react";
import type { ComponentType } from "react";

import { PRIVACY_POLICY_URL } from "../../legalLinks";
import { useManagedPolicy } from "../../state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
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
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "welcome background contact",
  });
  const settings = backgroundNetworkControlSettings(config);
  if (settings === null) return null;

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
            lockedKind={(contact) =>
              isManagedSettingPath(policy, `backgroundNetworkOverrides.${contact}`)
            }
            disabled={!canWrite}
            // One kind per write, applied to the server's own settings: quick switches never
            // build on a record the server has not sent back yet.
            onChange={(contact, blocked) =>
              void updateSettings({
                environmentId,
                input: { patch: { setBackgroundNetworkKind: { contact, blocked } } },
              })
            }
          />
        </div>
      </div>
    </section>
  );
}

/**
 * Fork: upstream's telemetry notice, for a server without the fork setting (upstream T3 Code). A
 * fork server shows the Network band instead, which also links the privacy policy.
 */
export function ForkWelcomeTelemetryNotice({
  environmentId,
  notice: Notice,
}: {
  readonly environmentId: EnvironmentId;
  readonly notice: ComponentType<{ readonly environmentId: EnvironmentId }>;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return backgroundNetworkControlSettings(config) === null ? (
    <Notice environmentId={environmentId} />
  ) : null;
}
