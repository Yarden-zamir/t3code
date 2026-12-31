import { assert, it } from "vite-plus/test";

import { forkCatalog } from "./fork-nitro-i18n.ts";

it("holds only the messages that upstream lacks, and keeps their translations", () => {
  const source = { both: "Cancel", fork: "Service token", added: "New text" };
  const upstream = { both: "Cancel", upstreamOnly: "Old text" };
  const german = { both: "Abbruch", fork: "Diensttoken", gone: "Weg" };
  assert.deepStrictEqual(forkCatalog(source, upstream, german), {
    fork: "Diensttoken",
    added: "New text",
  });
  assert.deepStrictEqual(forkCatalog(source, source, german), {});
});
