import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { peerLinkAutoMovePatch, peerLinkAutoMoveSwitch } from "./peerLinkAutoMove.ts";

const box = EnvironmentId.make("environment-box");
const vps = EnvironmentId.make("environment-vps");
const settings = { peerLinkAutoMove: { [box]: true as const, [vps]: true as const } };
const policy = (lockedSettings: ReadonlyArray<string>) => ({
  organization: "Example Corp",
  lockedSettings,
});
const state = (
  link: EnvironmentId,
  access: "full-access" | "auto",
  overrides: Partial<Parameters<typeof peerLinkAutoMoveSwitch>[0]> = {},
) =>
  peerLinkAutoMoveSwitch({
    link: { environmentId: link, access },
    settings,
    policy: undefined,
    canWrite: true,
    ...overrides,
  });

describe("peerLinkAutoMoveSwitch", () => {
  it("locks one link's switch for its own lock and every switch for a lock on the whole map", () => {
    const oneLink = policy([`peerLinkAutoMove.${box}`]);
    expect(state(box, "full-access", { policy: oneLink }).lock).toEqual({
      kind: "managed",
      organization: "Example Corp",
    });
    expect(state(vps, "full-access", { policy: oneLink }).lock).toBeNull();
    const wholeMap = policy(["peerLinkAutoMove"]);
    expect(
      [box, vps].map((link) => state(link, "full-access", { policy: wholeMap }).lock?.kind),
    ).toEqual(["managed", "managed"]);
  });

  it("is never on below a full-access link, even with a stored opt-in", () => {
    expect(state(vps, "auto")).toEqual({ checked: false, lock: { kind: "access" } });
    expect(state(box, "full-access")).toEqual({ checked: true, lock: null });
  });

  it("locks without settings write access or before settings load", () => {
    expect(state(box, "full-access", { canWrite: false }).lock).toEqual({ kind: "permission" });
    expect(state(box, "full-access", { settings: null })).toEqual({
      checked: false,
      lock: { kind: "permission" },
    });
  });

  it("turns one link off without touching the others", () => {
    expect(peerLinkAutoMovePatch(box, false)).toEqual({ peerLinkAutoMove: { [box]: null } });
    expect(peerLinkAutoMovePatch(vps, true)).toEqual({ peerLinkAutoMove: { [vps]: true } });
  });
});
