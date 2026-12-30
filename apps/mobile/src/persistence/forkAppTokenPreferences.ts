import type { AppTokenState } from "@t3tools/client-runtime/fork/appTokenRepair";
import * as Schema from "effect/Schema";

/** Fork: what the app token repair saves (client-runtime `fork/appTokenRepair.ts`). */
export type AppTokenPreferences = AppTokenState;

const isStringArray = Schema.is(Schema.Array(Schema.String));
const isAppTokenClient = Schema.is(
  Schema.Struct({ machinesUrl: Schema.String, clientId: Schema.optionalKey(Schema.String) }),
);

/** The valid fields of a stored preferences document. */
export function appTokenPreferences(parsed: Partial<Record<keyof AppTokenState, unknown>>) {
  const { appTokenClient, appTokenDisabledEnvironmentIds, appTokenRemovedOrigins } = parsed;
  return {
    ...(isAppTokenClient(appTokenClient) ? { appTokenClient } : {}),
    ...(isStringArray(appTokenDisabledEnvironmentIds) ? { appTokenDisabledEnvironmentIds } : {}),
    ...(isStringArray(appTokenRemovedOrigins) ? { appTokenRemovedOrigins } : {}),
  } satisfies AppTokenPreferences;
}
