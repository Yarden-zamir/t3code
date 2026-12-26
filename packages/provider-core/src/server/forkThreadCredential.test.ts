// oxlint-disable effecttsgo/node-builtin-import -- the guard reads the adapter sources of this checkout.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { NO_KITSHN_IDENTITY_FILE, withThreadCredential } from "./forkThreadCredential.ts";

const session = {
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer thread-a",
  kitshnAttestFile: "/state/kitshn-attest/session-a",
};

it("puts the thread credential in the shell environment and keeps the rest", () => {
  assert.deepStrictEqual(withThreadCredential({ PATH: "/usr/bin" }, session), {
    PATH: "/usr/bin",
    T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:43123/mcp",
    T3_ACP_MCP_AUTHORIZATION: "Bearer thread-a",
    // An empty token makes the kitshn CLI read the file.
    KITSHN_ATTEST: "",
    KITSHN_ATTEST_FILE: "/state/kitshn-attest/session-a",
  });
});

it("gives a shell without a thread a file that cannot exist, never an inherited identity", () => {
  const inherited = {
    PATH: "/usr/bin",
    T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:9999/mcp",
    T3_ACP_MCP_AUTHORIZATION: "Bearer outer-thread",
    KITSHN_ATTEST: "attest-outer-thread",
    KITSHN_ATTEST_FILE: "/outer/attest",
  };
  // The kitshn CLI refuses a missing file. An empty name would make it use the user's own login.
  const refused = { KITSHN_ATTEST: "", KITSHN_ATTEST_FILE: NO_KITSHN_IDENTITY_FILE };
  assert.isFalse(NodeFS.existsSync(NO_KITSHN_IDENTITY_FILE));
  assert.deepStrictEqual(withThreadCredential(inherited, undefined), {
    PATH: "/usr/bin",
    T3_ACP_MCP_ENDPOINT: "",
    T3_ACP_MCP_AUTHORIZATION: "",
    ...refused,
  });
  const noAttest = { endpoint: session.endpoint, authorizationHeader: session.authorizationHeader };
  assert.deepInclude(withThreadCredential(inherited, noAttest), {
    T3_ACP_MCP_AUTHORIZATION: "Bearer thread-a",
    ...refused,
  });
});

// A shell that is told to use kitshn must hold its thread's identity, or kitshn refuses each call.
it("gives the kitshn line only where the same adapter gives the thread credential", () => {
  const root = NodePath.resolve(import.meta.dirname, "../../../..");
  const adapters = NodeFS.globSync(
    ["packages/provider-*/src/server/**/*.ts", "apps/server/src/orchestration-v2/Adapters/*.ts"],
    { cwd: root },
  ).filter((file) => !/\.(test|testkit)\.ts$/.test(file));
  const source = (file: string) => NodeFS.readFileSync(NodePath.join(root, file), "utf8");
  const withLine = adapters.filter((file) => /\bkitshn: .*\.kitshn\b/.test(source(file)));
  assert.isAtLeast(withLine.length, 6);
  assert.deepStrictEqual(
    withLine.filter(
      (file) => !/\b(withThreadCredential|threadCredentialEnvironment)\(/.test(source(file)),
    ),
    [],
  );
});
