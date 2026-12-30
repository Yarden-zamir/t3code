import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-i18n";

import { routeRefusal } from "./forkInviteRoute.ts";

it("refuses a device invite as a route, and names where to use it", () => {
  const invite = "https://kitshn.example.com/join/device#code=0123456789abcdef0123456789abcdef";
  const mac = EnvironmentId.make("mac");
  expect(routeRefusal(invite, mac, mSource)).toContain("Add environment");
  expect(routeRefusal(invite, undefined, mSource)).toBeNull();
  expect(routeRefusal("https://mac.example.com/#token=abc", mac, mSource)).toBeNull();
});
