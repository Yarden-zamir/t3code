import { expect, it } from "@effect/vitest";

import { accessTokenBelongsElsewhere } from "./forkAccessTokenTarget.ts";

it("empties the typed token when a link names another address, not while somebody types", () => {
  const typed = { host: "https://mac.example.com", linkKey: 0 };
  expect(accessTokenBelongsElsewhere(typed, { host: "https://nas.test", linkKey: 1 })).toBe(true);
  expect(accessTokenBelongsElsewhere(typed, { host: "https://nas.test", linkKey: 0 })).toBe(false);
  // The same address, as a link that only brings the code.
  expect(accessTokenBelongsElsewhere(typed, { host: "mac.example.com", linkKey: 1 })).toBe(false);
});
