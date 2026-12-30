import { useAtomValue } from "@effect/atom-react";
import { requestAppTokenSync } from "@t3tools/client-runtime/fork/appTokenRepair";
import { appTokenProblemAtom } from "@t3tools/client-runtime/fork/appTokenRepairErrors";
import { msg } from "gt-i18n";

import { appTokenStateAtom } from "../../connection/forkAppToken.ts";
import { useMessages } from "../../i18n/messages.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";

/**
 * Fork: the kitshn device token of this app. "Refresh machines" reads the machine list from kitshn
 * now, so it works while no machine is connected.
 */
export function ForkAppTokenSection() {
  const m = useMessages();
  const client = useAtomValue(appTokenStateAtom).appTokenClient;
  const problem = useAtomValue(appTokenProblemAtom);
  if (client === undefined) return null;
  return (
    <GroupedSection
      title={m(msg("App token"))}
      problem={problem === null ? undefined : m(problem)}
      footer={m(
        msg(
          "This phone checks kitshn when the app opens. If a machine ends its session, the phone pairs again automatically.",
        ),
      )}
    >
      <GroupedRow
        icon="arrow.clockwise"
        title={m(msg("Refresh machines"))}
        subtitle={URL.parse(client.machinesUrl)?.host ?? ""}
        onPress={requestAppTokenSync}
      />
    </GroupedSection>
  );
}
