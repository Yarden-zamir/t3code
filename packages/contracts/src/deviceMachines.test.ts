import { describe, expect, it } from "vite-plus/test";

import {
  deviceMachinesUrl,
  MachineId,
  movedKitshnUrl,
  sameKitshnZone,
  t3AppMachines,
} from "./machineMap.ts";

describe("device machine list (K-1601)", () => {
  it("asks kitshn of the zone of a T3 host", () => {
    expect(deviceMachinesUrl("https://t3-vps.example.com")).toBe(
      "https://kitshn.example.com/device/machines",
    );
    expect(deviceMachinesUrl("http://localhost:3773")).toBeNull();
    expect(deviceMachinesUrl("https://kitshn.example.com")).toBe(
      "https://kitshn.example.com/device/machines",
    );
    for (const other of [
      "https://mac.example.com",
      "https://t3-.example.com",
      "http://t3-vps.example.com",
      "https://t3-vps.com",
      "https://10.0.0.2",
    ]) {
      expect(deviceMachinesUrl(other)).toBeNull();
    }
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

it("knows the addresses of a kitshn by whole host labels", () => {
  const kitshn = "https://kitshn.example.com/device/machines";
  for (const own of [
    "https://kitshn.example.com",
    "https://t3-mac.example.com",
    "https://deep.t3-mac.example.com",
  ]) {
    expect(sameKitshnZone(own, kitshn)).toBe(true);
  }
  for (const other of [
    "https://t3-mac.other-example.com",
    "https://t3-mac.example.com.other.test",
    "https://t3-mac.example.org",
    "https://example.com",
    "http://t3-mac.example.com",
    "not a url",
  ]) {
    expect(sameKitshnZone(other, kitshn)).toBe(false);
  }
  // A kitshn without a zone of its own knows only its own host.
  expect(sameKitshnZone("https://t3-mac.dev", "https://kitshn.dev/m")).toBe(false);
  expect(sameKitshnZone("https://10.0.0.3", "https://10.0.0.2/m")).toBe(false);
});
