import { assert, it } from "@effect/vitest";
import { isKeyFailure } from "./key-failure.ts";
import { summarize } from "./run.ts";

const apiError = (type: string, message = "", details?: unknown) =>
  JSON.stringify({ type: "error", error: { type, message, ...(details ? { details } : {}) } });

it("leaves fallback tokens out of the cost and says how many requests the fallback served", () => {
  const million = { input: 1_000_000, output: 0, cacheWrite: 0, cacheRead: 0 };
  const none = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  const row = (served: "primary" | "fallback") => ({
    id: "A",
    kind: "bad" as const,
    pattern: "p",
    role: "top",
    pass: true,
    usage: million,
    shellUsage: none,
    fallbackUsage: served === "fallback" ? million : none,
    fallbackShellUsage: none,
    endpoints: { primary: served === "primary" ? 1 : 0, fallback: served === "fallback" ? 1 : 0 },
  });
  const summary = summarize([row("primary"), row("fallback")], {
    header: "run",
    shellModel: "claude-haiku-5-5",
    model: "claude-sonnet-5-5",
  });
  // Sonnet input is $2 per million tokens: only the primary sample's million is billed.
  assert.include(summary, "- Estimated cost $2.00");
  assert.include(summary, "input 2000000");
  assert.include(summary, "served 1 of 2 Claude requests, in 1 samples");
});

it.each([
  [401, apiError("authentication_error", "invalid x-api-key"), true],
  [402, apiError("billing_error"), true],
  [403, apiError("permission_error"), true],
  [403, "<html>Forbidden</html>", true],
  [
    400,
    apiError(
      "invalid_request_error",
      "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
    ),
    true,
  ],
  [429, apiError("rate_limit_error", "", { error_code: "enforced_spend_limit_reached" }), true],
  [
    429,
    apiError("rate_limit_error", "Number of request tokens has exceeded your rate limit."),
    false,
  ],
  [529, apiError("overloaded_error", "Overloaded"), false],
  [500, apiError("api_error", "Internal server error"), false],
  [400, apiError("invalid_request_error", "messages: roles must alternate"), false],
  [400, "not json", false],
] as const)("a %i answer moves the run to the fallback: %s → %s", (status, body, expected) => {
  assert.strictEqual(isKeyFailure(status, body), expected);
});
