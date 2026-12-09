import { describe, expect, it } from "vite-plus/test";

import { deviceMachinesUrl, MachineId, movedKitshnUrl, t3AppMachines } from "./machineMap.ts";

describe("device machine list (K-1601)", () => {
  it("asks kitshn of the zone of a T3 host", () => {
    expect(deviceMachinesUrl("https://t3-vps.example.com")).toBe(
      "https://kitshn.example.com/device/machines",
    );
    expect(deviceMachinesUrl("http://localhost:3773")).toBeNull();
  });

  it("moves a URL saved on the old kit. host to kitshn. (K-1209)", () => {
    expect(movedKitshnUrl("https://kit.example.com/device/machines")).toBe(
      "https://kitshn.example.com/device/machines",
    );
    expect(movedKitshnUrl("https://kitshn.example.com/device/machines")).toBe(
      "https://kitshn.example.com/device/machines",
    );
  });

  it("keeps only the T3 app cards, in the shape of the portal list", () => {
    const machine = (kind: string, id = "vps") => ({
      id: MachineId.make(id),
      name: "VPS",
      origin: `https://t3-${id}.example.com`,
      card: "c1",
      kind,
      level: "use",
    });
    // kitshn 3 names the card `t3-app`, kitshn 2 `t3.app`; one list can hold both.
    expect(
      t3AppMachines({
        machines: [
          machine("t3-app", "mac"),
          machine("t3.app"),
          machine("t3.agents"),
          machine("t3-agents"),
        ],
      }),
    ).toEqual({
      machines: [
        { id: "mac", name: "VPS", origin: "https://t3-mac.example.com" },
        { id: "vps", name: "VPS", origin: "https://t3-vps.example.com" },
      ],
    });
    expect(
      t3AppMachines({ machines: [{ ...machine("t3.app"), online: false }] }).machines[0]?.online,
    ).toBe(false);
  });
});
