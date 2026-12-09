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

  it("keeps only the T3 cards, in the shape of the portal list", () => {
    const machine = (capabilities: ReadonlyArray<string>, id = "vps") => ({
      id: MachineId.make(id),
      name: "VPS",
      origin: `https://t3-${id}.example.com`,
      card: "c1",
      capabilities,
      level: "use",
    });
    expect(
      t3AppMachines({
        machines: [
          machine(["actions", "external:t3"], "mac"),
          machine(["external:t3"]),
          machine(["external:t3code"]),
          machine(["workload"]),
        ],
      }),
    ).toEqual({
      machines: [
        { id: "mac", name: "VPS", origin: "https://t3-mac.example.com" },
        { id: "vps", name: "VPS", origin: "https://t3-vps.example.com" },
      ],
    });
    expect(
      t3AppMachines({ machines: [{ ...machine(["external:t3"]), online: false }] }).machines[0]
        ?.online,
    ).toBe(false);
  });
});
