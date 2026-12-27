import type { ProviderSnapshotIcon } from "@t3tools/contracts/forkSettings";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

const emoji = { kind: "emoji", emoji: "🧪" } as const;

it.each([
  { shows: "the logo with the badge", icon: undefined, emojiShown: false, badge: true },
  { shows: "an own icon without the badge", icon: emoji, emojiShown: true, badge: false },
  {
    shows: "the icon of the kind with the badge",
    icon: { ...emoji, fromType: true },
    emojiShown: true,
    badge: true,
  },
] satisfies ReadonlyArray<{
  shows: string;
  icon: ProviderSnapshotIcon | undefined;
  emojiShown: boolean;
  badge: boolean;
}>)("shows $shows", async ({ icon, emojiShown, badge }) => {
  await using screen = await render(
    <>
      {["claudeAgent", "openaiCompatible", "acpRegistry"].map((driver) => (
        <ProviderInstanceIcon
          key={driver}
          driverKind={ProviderDriverKind.make(driver)}
          displayName="Demo Work"
          customIcon={icon}
          showBadge
          badgeText="DW"
        />
      ))}
    </>,
  );
  const text = screen.container.textContent ?? "";
  expect(text.includes("🧪")).toBe(emojiShown);
  // The tile of an own endpoint spells the initials itself, so it has no badge without an icon.
  expect(text.split("DW").length - 1).toBe(badge ? 3 : 0);
});
