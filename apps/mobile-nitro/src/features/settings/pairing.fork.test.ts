import { expect, it } from "@effect/vitest";

import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing.ts";

const invite = "https://kitshn.example.com/join/device#code=0123456789abcdef0123456789abcdef";

it("keeps a kitshn device invite whole, from a scan, a link of the fork's app or a paste", () => {
  for (const scheme of ["t3nitro", "t3nitro-fork", "t3nitro-fork-dev"]) {
    const link = `${scheme}://connections/new?pairingUrl=${encodeURIComponent(invite)}`;
    expect(extractPairingUrlFromQrPayload(link)).toBe(invite);
  }
  const { host, code } = parsePairingUrl(extractPairingUrlFromQrPayload(invite));
  expect(buildPairingUrl(host, code)).toBe(invite);
  // An ordinary pairing link is still split into its address and code.
  expect(parsePairingUrl("https://box.example/#token=abc")).toEqual({
    host: "https://box.example",
    code: "abc",
  });
});
