import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const ApiErrorBody = Schema.Struct({
  error: Schema.Struct({
    type: Schema.String,
    message: Schema.optional(Schema.String),
    details: Schema.optional(
      Schema.NullOr(Schema.Struct({ error_code: Schema.optional(Schema.String) })),
    ),
  }),
});
const decodeApiErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(ApiErrorBody));
const KEY_ERROR_TYPES = new Set(["authentication_error", "billing_error", "permission_error"]);

/**
 * Whether a Messages API error means the key cannot pay for or reach the model, so a run moves to
 * its fallback endpoint. Rate limits (429) and overload (529) are retried instead, except the 429
 * for a spent monthly cap. Shapes: https://platform.claude.com/docs/en/api/errors
 */
export const isKeyFailure = (status: number, body: string) => {
  if (status === 401 || status === 402 || status === 403) return true;
  const error = Option.getOrUndefined(decodeApiErrorBody(body))?.error;
  if (error === undefined) return false;
  return (
    KEY_ERROR_TYPES.has(error.type) ||
    error.details?.error_code === "enforced_spend_limit_reached" ||
    // A key with no credit gets a plain 400 invalid_request_error; only its message names the cause.
    (status === 400 && (error.message ?? "").toLowerCase().includes("credit balance is too low"))
  );
};
