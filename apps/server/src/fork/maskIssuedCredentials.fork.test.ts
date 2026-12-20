import { describe, expect, it } from "@effect/vitest";

import { maskIssuedCredentials, maskStreamChunk } from "./maskIssuedCredentials.ts";

const pairing = "t3code-pairing-credential-ABCDEFGH2345";
const access = "t3code-access-token-eyJ2IjoxfQ.c2lnbmF0dXJl";

describe("maskIssuedCredentials", () => {
  it("masks every prefixed credential, keeps its kind, and is stable when run again", () => {
    const text = `{"credential":"${pairing}"} Bearer ${access}. kaccess.x ghp_notOurs`;
    const masked = maskIssuedCredentials(text);
    expect(masked).toBe(
      '{"credential":"t3code-pairing-credential-REDACTED"} Bearer t3code-access-token-REDACTED. kaccess.x ghp_notOurs',
    );
    expect(maskIssuedCredentials(masked)).toBe(masked);
  });

  // A pattern that backtracks would hang here and hit the test timeout.
  it("stays linear on large output full of near misses", () => {
    const text = "t3code-pairing-credential ".repeat(200_000) + pairing;
    expect(maskIssuedCredentials(text).endsWith("t3code-pairing-credential-REDACTED")).toBe(true);
  });
});

describe("maskStreamChunk", () => {
  it("never sends any part of a credential cut across chunks", () => {
    const output = `token: ${access}\ndone\n`;
    for (let cut = 1; cut < output.length; cut += 1) {
      const first = maskStreamChunk("", output.slice(0, cut));
      const second = maskStreamChunk(first.carry, output.slice(cut));
      const sent = first.ready + second.ready + second.carry;
      expect(sent).toBe("token: t3code-access-token-REDACTED\ndone\n");
    }
  });

  it("ends a value at `..` the same way in stored text and at every chunk cut", () => {
    const output = `${access}..done`;
    const expected = "t3code-access-token-REDACTED..done";
    expect(maskIssuedCredentials(output)).toBe(expected);
    for (let cut = 1; cut < output.length; cut += 1) {
      const first = maskStreamChunk("", output.slice(0, cut));
      const second = maskStreamChunk(first.carry, output.slice(cut));
      expect(first.ready + second.ready + second.carry).toBe(expected);
    }
  });

  it("keeps the carry short when progress dots follow a credential", () => {
    let state = maskStreamChunk("", `pulling ${access}`);
    let sent = state.ready;
    for (let dot = 0; dot < 1_000; dot += 1) {
      state = maskStreamChunk(state.carry, ".");
      sent += state.ready;
      expect(state.carry.length).toBeLessThan(40);
    }
    expect(sent + state.carry).toBe(`pulling t3code-access-token-REDACTED${".".repeat(1_000)}`);
  });
});
