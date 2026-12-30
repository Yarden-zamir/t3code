import { useAtomValue } from "@effect/atom-react";
import { REPAIRING_MESSAGE } from "@t3tools/client-runtime/fork/appTokenClient";
import { requestAppTokenSync } from "@t3tools/client-runtime/fork/appTokenRepair";
import { appTokenRepairErrorAtom } from "@t3tools/client-runtime/fork/appTokenRepairErrors";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { View } from "nitro-ui-renderer";

import { appTokenStateAtom } from "../../connection/forkAppToken.ts";
import { useMessages } from "../../i18n/messages.ts";
import { environmentCatalog } from "../../state/environmentCatalog.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { SETTINGS_SECTION_GAP } from "./controls.tsx";
import { useEnvironmentPage } from "./environmentPage.ts";

/** What stops the repair, such as a refused device token. The same reason holds for each machine. */
const problemAtom = Atom.make((get) => {
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    const error = entry.enabled ? get(appTokenRepairErrorAtom(environmentId)) : null;
    if (error !== null && error !== REPAIRING_MESSAGE) return error;
  }
  return null;
});

/**
 * Fork: the kitshn device token of this app. "Refresh machines" reads the machine list from kitshn
 * now, so it works while no machine is connected.
 */
export function ForkAppTokenSection() {
  const m = useMessages();
  const client = useAtomValue(appTokenStateAtom).appTokenClient;
  const problem = useAtomValue(problemAtom);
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

/** Fork: on the page of a machine, why the device token cannot reconnect it, before other advice. */
export function ForkAppTokenProblem() {
  const m = useMessages();
  const theme = useTheme();
  const { entry } = useEnvironmentPage().presentation;
  const error = useAtomValue(appTokenRepairErrorAtom(entry.target.environmentId));
  if (error === null || error === REPAIRING_MESSAGE) return null;
  return (
    <View layout={{ paddingBottom: SETTINGS_SECTION_GAP }}>
      <GroupedSection>
        <GroupedRow
          icon="exclamationmark.triangle"
          iconColor={theme.danger}
          title={m(msg("App token"))}
          subtitle={m(error)}
          subtitleLines={0}
        />
      </GroupedSection>
    </View>
  );
}
