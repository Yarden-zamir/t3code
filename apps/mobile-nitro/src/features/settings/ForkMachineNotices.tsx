import { useAtomValue } from "@effect/atom-react";
import { appTokenNoticesAtom } from "@t3tools/client-runtime/fork/appTokenRepairErrors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useMessages } from "../../i18n/messages.ts";
import { environmentCatalog } from "../../state/environments.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";

/** Fork: what the machine list of kitshn says about saved machines, also about a connected one. */
export function ForkMachineNotices(props: { readonly onOpen: (id: EnvironmentId) => void }) {
  const m = useMessages();
  const notices = useAtomValue(appTokenNoticesAtom);
  const { entries } = useAtomValue(environmentCatalog.catalogValueAtom);
  const shown = notices.flatMap(({ environmentId, message }) => {
    const label = entries.get(environmentId)?.target.label;
    return label === undefined ? [] : [{ environmentId, label, text: m(message) }];
  });
  if (shown.length === 0) return null;
  return (
    <GroupedSection separated>
      {shown.map(({ environmentId, label, text }) => (
        <GroupedRow
          key={environmentId}
          icon="exclamationmark.triangle"
          title={label}
          subtitle={text}
          subtitleLines={0}
          chevron
          onPress={() => props.onOpen(environmentId)}
        />
      ))}
    </GroupedSection>
  );
}
