import { afterEach, describe, expect, it } from "@effect/vitest";

import { makeKitshnTransport } from "./clientEnroll.ts";
import { setRequestHeaderRules } from "./requestHeaderRules.ts";

const token = (clientId: string) => [
  { name: "CF-Access-Client-Id", value: clientId },
  { name: "CF-Access-Client-Secret", value: "the-secret" },
];

afterEach(() => {
  setRequestHeaderRules([]);
});

function answer(body: string, options: { readonly url: string; readonly status?: number }) {
  const response = new Response(body, { status: options.status ?? 200 });
  Object.defineProperty(response, "url", { value: options.url });
  return response;
}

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
