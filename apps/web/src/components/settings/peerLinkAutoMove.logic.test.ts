import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { peerLinkAutoMoveManagedBy } from "./peerLinkAutoMove.logic";

const box = EnvironmentId.make("environment-box");
const vps = EnvironmentId.make("environment-vps");
const policy = (lockedSettings: ReadonlyArray<string>) => ({
  organization: "Example Corp",
  lockedSettings,
});

it("locks one link's switch for its own lock and every switch for a lock on the whole map", () => {
  const oneLink = policy([`peerLinkAutoMove.${box}`]);
  expect(peerLinkAutoMoveManagedBy(oneLink, box)).toBe("Example Corp");
  expect(peerLinkAutoMoveManagedBy(oneLink, vps)).toBeUndefined();
  const wholeMap = policy(["peerLinkAutoMove"]);
  expect([box, vps].map((link) => peerLinkAutoMoveManagedBy(wholeMap, link))).toEqual([
    "Example Corp",
    "Example Corp",
  ]);
  expect(peerLinkAutoMoveManagedBy(undefined, box)).toBeUndefined();
});
