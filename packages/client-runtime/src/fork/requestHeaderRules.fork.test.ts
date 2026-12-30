import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  addRequestHeadersTo,
  isCloudflareAccessChallenged,
  mergeWebSocketHeaders,
  setRequestHeaderRules,
  withRequestHeaders,
} from "./requestHeaderRules.ts";

const machine = "https://mac.example.com";

afterEach(() => setRequestHeaderRules([]));

function saveToken() {
  setRequestHeaderRules([
    { origin: machine, headers: [{ name: "CF-Access-Client-Id", value: "id-1" }] },
  ]);
}

/** A fetch that answers `url` and records the headers of each request. */
function recordingFetch(answer: { readonly url?: string; readonly status?: number } = {}) {
  const sent: Array<{ readonly url: string; readonly headers: Headers }> = [];
  const send: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    sent.push({ url, headers: new Headers(init?.headers) });
    const response = new Response("{}", { status: answer.status ?? 200 });
    Object.defineProperty(response, "url", { value: answer.url ?? url });
    return response;
  };
  return { sent, send: addRequestHeadersTo(send) };
}

describe("addRequestHeadersTo", () => {
  it("sends the headers to the exact origin only, and keeps the headers of the caller", async () => {
    saveToken();
    const { sent, send } = recordingFetch();
    await send(`${machine}/api/x`, { headers: { authorization: "Bearer session" } });
    await send(new URL(`${machine}:443/api/y`));
    for (const other of [
      "http://mac.example.com/",
      "https://mac.example.com:8443/",
      "https://mac.example.com.evil.test/",
      "https://evil.test/?next=https://mac.example.com",
    ]) {
      await send(other);
    }
    expect(sent.map(({ headers }) => headers.get("CF-Access-Client-Id"))).toEqual([
      "id-1",
      "id-1",
      null,
      null,
      null,
      null,
    ]);
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer session");
  });

  it("reports a request that a redirect took to the login page, until the machine answers", async () => {
    saveToken();
    const login = recordingFetch({ url: "https://team.cloudflareaccess.com/cdn-cgi/access/login" });
    await login.send(`${machine}/api/x`);
    expect(isCloudflareAccessChallenged(machine)).toBe(true);
    await recordingFetch().send(`${machine}/api/x`);
    expect(isCloudflareAccessChallenged(machine)).toBe(false);
  });
});

it("gives an image source the headers of its own origin only", () => {
  saveToken();
  expect(withRequestHeaders({ uri: `${machine}/a.png` })).toEqual({
    uri: `${machine}/a.png`,
    headers: { "CF-Access-Client-Id": "id-1" },
  });
  expect(withRequestHeaders({ uri: "https://cdn.test/a.png" })).toEqual({
    uri: "https://cdn.test/a.png",
  });
});

describe("mergeWebSocketHeaders", () => {
  it("merges per-origin headers with caller headers and lets caller headers win case-insensitively", () => {
    expect(mergeWebSocketHeaders(undefined, undefined)).toBeUndefined();
    expect(
      mergeWebSocketHeaders(
        {
          "CF-Access-Client-Id": "id-1",
          "CF-Access-Client-Secret": "secret-1",
          Authorization: "Bearer old",
        },
        { authorization: "Bearer fresh" },
      ),
    ).toEqual({
      "CF-Access-Client-Id": "id-1",
      "CF-Access-Client-Secret": "secret-1",
      authorization: "Bearer fresh",
    });
  });
});
