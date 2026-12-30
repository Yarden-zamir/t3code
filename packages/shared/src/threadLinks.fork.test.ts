import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  bareThreadLinkMatches,
  formatThreadLink,
  parseThreadLinkHref,
  replaceThreadLinks,
} from "./threadLinks.ts";
import { threadLinkMessageId } from "./threadMessageLinks.ts";

describe("thread links", () => {
  it("copies a message destination without changing literal ids", () => {
    const ref = {
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread:mcp%3A1"),
    };
    const link = formatThreadLink(ref, "Message", "message:provider%3A2");
    expect(link).toBe("[Message](t3-thread://v2/env-1/thread:mcp%3A1#message:provider%3A2)");
    const href = link.slice("[Message](".length, -1);
    expect(parseThreadLinkHref(href)).toEqual(ref);
    expect(threadLinkMessageId(href)).toBe("message:provider%3A2");
    expect(parseThreadLinkHref("t3-thread://v1/t1#m1")).toEqual({
      environmentId: null,
      threadId: "t1",
    });
  });

  const hrefs = (markdown: string) => {
    const found: string[] = [];
    replaceThreadLinks(markdown, (_link, _label, href) => void found.push(href));
    return found;
  };
  const CUSTOM = "t3-thread://v2/env-1/thread:a#message:provider%3A_2_:x";
  const HOSTED = "https://app.t3.codes/threads/env-1/t1#message:2";

  it.each([CUSTOM, HOSTED, "t3-thread://v1/t1#m1"])("reads %s in each form of a link", (href) => {
    for (const markdown of [
      href,
      `See ${href}.`,
      `(${href}), then`,
      `<${href}>`,
      `[Message](${href})`,
      `| ${href} |\n| --- |`,
    ]) {
      expect(hrefs(markdown), markdown).toEqual([href]);
    }
    expect(hrefs(`\`${href}\``)).toEqual([]);
  });

  it("matches a bare message link in plain text as one link", () => {
    expect([...bareThreadLinkMatches(`Open ${CUSTOM}, please`)].map(([href]) => href)).toEqual([
      CUSTOM,
    ]);
  });

  /* oxlint-disable t3code/no-wall-clock-in-tests -- it compares two sizes of the same match in one run, so a slow machine slows both */
  it.each([
    { name: "message id", start: "t1#m", part: "_", end: "=bad" },
    { name: "message id with colons", start: "t1#m", part: "_:", end: "=bad" },
    { name: "thread id", start: "t", part: "_", end: "#m=bad" },
    { name: "thread id with colons", start: "t", part: "_:", end: "a#m=bad" },
    { name: "thread id of path segments", start: "t", part: "_/", end: "a#m=bad" },
    { name: "environment id", prefix: "t3-thread://v2/", start: "e", part: "_", end: "/t#m=bad" },
  ])(
    "reads a long broken $name in linear time",
    ({ prefix = "t3-thread://v1/", start, part, end }) => {
      const fastest = (length: number) => {
        const text = `${prefix}${start}${part.repeat(length / part.length)}${end}`;
        const times = Array.from({ length: 5 }, () => {
          const start = performance.now();
          // Only our pattern: the Markdown parser has costs of its own.
          expect([...bareThreadLinkMatches(text)]).toEqual([]);
          return performance.now() - start;
        });
        return Math.min(...times);
      };
      // 16 times the text: a linear match takes about 16 times as long, a quadratic one 256 times.
      expect(fastest(64_000) / fastest(4_000)).toBeLessThan(80);
    },
  );
  /* oxlint-enable t3code/no-wall-clock-in-tests */

  it("leaves a bare link whose fragment is app state or no message as text", () => {
    for (const fragment of ["#assistant-citation=a", "#codex-auth=x", "#", "#m1#m2", "#m1?x=1"]) {
      expect(hrefs(`t3-thread://v2/env-1/t1${fragment}`), fragment).toEqual([]);
      expect(hrefs(`https://app.t3.codes/threads/env-1/t1${fragment}`), fragment).toEqual([]);
    }
  });
});
