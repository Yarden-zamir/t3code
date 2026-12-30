import { expect, it } from "vite-plus/test";

import { deviceMachinesUrl, sameKitshnZone } from "./kitshnZone.ts";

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

it("takes no public suffix for the zone of a kitshn", () => {
  for (const suffix of ["co.uk", "trycloudflare.com", "workers.dev", "duckdns.org", "com."]) {
    expect(sameKitshnZone(`https://t3-mac.${suffix}`, `https://kitshn.${suffix}/m`)).toBe(false);
    expect(deviceMachinesUrl(`https://t3-mac.${suffix}`)).toBeNull();
  }
  for (const zone of ["example.co.uk", "me.workers.dev", "example.com.", "home.example.com"]) {
    expect(sameKitshnZone(`https://t3-mac.${zone}`, `https://kitshn.${zone}/m`)).toBe(true);
  }
  expect(sameKitshnZone("https://t3-mac.example.com", "https://kitshn.example.com./m")).toBe(true);
});
