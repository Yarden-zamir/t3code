import { afterEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { issueMachinePairingCredential, makeKitshnTransport } from "./clientEnroll.ts";
import { setRequestHeaderRules } from "./requestHeaderRules.ts";

const machine = "https://mac.example.com";
const token = (clientId: string) => [
  { name: "CF-Access-Client-Id", value: clientId },
  { name: "CF-Access-Client-Secret", value: "the-secret" },
];

afterEach(() => {
  setRequestHeaderRules([]);
  vi.useRealTimers();
});

function answer(body: string, options: { readonly url: string; readonly status?: number }) {
  const response = new Response(body, { status: options.status ?? 200 });
  Object.defineProperty(response, "url", { value: options.url });
  return response;
}

describe("issueMachinePairingCredential", () => {
  it("never takes the login page of a gate for the answer of the machine", async () => {
    vi.useFakeTimers();
    setRequestHeaderRules([{ origin: machine, headers: token("phone.access") }]);
    let requests = 0;
    // The page even holds a valid answer: only its address tells that the machine did not give it.
    const send: typeof fetch = async () => {
      requests += 1;
      return answer(
        JSON.stringify({ id: "x", credential: "stolen", expiresAt: "2027-01-01T00:00:00.000Z" }),
        { url: "https://login.gate.test/" },
      );
    };
    const issued = issueMachinePairingCredential(send, machine).then(
      () => "issued",
      (cause: Error) => cause.message,
    );
    await vi.runAllTimersAsync();
    const message = await issued;
    expect(message).toContain("The machine refused this phone");
    expect(message).not.toContain("the-secret");
    // A new token can need a moment, so the refusal is tried again.
    expect(requests).toBe(4);
  });
});

describe("makeKitshnTransport", () => {
  it("sends the token that it tries, not the one saved for kitshn", async () => {
    setRequestHeaderRules([{ origin: "https://kitshn.example.com", headers: token("saved") }]);
    let sent = new Headers();
    const transport = makeKitshnTransport(async (_input, init) => {
      sent = new Headers(init?.headers);
      return answer("{}", { url: "https://kitshn.example.com/device/machines" });
    });
    await transport({
      url: "https://kitshn.example.com/device/machines",
      method: "GET",
      headers: { "CF-Access-Client-Id": "tried" },
    });
    expect(sent.get("CF-Access-Client-Id")).toBe("tried");
  });
});
