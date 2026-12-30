import { afterEach, expect, it } from "@effect/vitest";
import { setRequestHeaderRules } from "@t3tools/client-runtime/fork/requestHeaderRules";
import { mSource } from "gt-i18n";

import { createRefusalLimit, gatedViewerMessage } from "./forkGatedViewer.ts";

afterEach(() => setRequestHeaderRules([]));

it("names the gate only for a machine that needs headers", () => {
  setRequestHeaderRules([
    { origin: "https://mac.example.com", headers: [{ name: "X-Gate", value: "open" }] },
  ]);
  expect(gatedViewerMessage("https://mac.example.com/api/device-hub", mSource)).toContain("gate");
  expect(gatedViewerMessage("http://192.168.1.2:3773/api/device-hub", mSource)).toBeNull();
});

it("stops at the third refusal in a row, and starts anew after a connection", () => {
  const limit = createRefusalLimit();
  expect([limit.refused(), limit.refused(), limit.refused(), limit.refused()]).toEqual([
    true,
    true,
    false,
    false,
  ]);
  limit.reset();
  expect(limit.refused()).toBe(true);
});
