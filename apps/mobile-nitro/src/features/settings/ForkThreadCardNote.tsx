import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useAnyThreadCardLayout } from "../home/forkThreadCardLayout.ts";

/** Fork: says which layout the thread rows use, while a machine sets one for the phone. */
export function ThreadCardLayoutNote() {
  const m = useMessages();
  if (useAnyThreadCardLayout() === null) return null;
  return (
    <GroupedSection
      footer={m(
        msg(
          "Your machines set this card for the threads in your list, and the preview shows it. The layout below still arranges settled and snoozed threads, and all rows again when the card is off. Change the card on web or desktop in Settings → Appearance → Thread cards.",
        ),
      )}
    >
      <GroupedRow
        icon="desktopcomputer"
        title={m(msg("Thread card of your machines"))}
        detail={m(msg({ context: "this thread row layout is the one in use" })`Active`)}
      />
    </GroupedSection>
  );
}
