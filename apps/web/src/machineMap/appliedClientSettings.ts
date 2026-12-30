import type { AppliedSharedSettings } from "@t3tools/client-runtime/fork/sharedClientSettings";
import type { SettingValues } from "@t3tools/contracts/machineMap";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Schema from "effect/Schema";

const APPLIED_KEY = "t3code:machine-map:applied-client-settings";
const decodeApplied = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

export function readAppliedClientSettings(): AppliedSharedSettings {
  const raw = globalThis.localStorage.getItem(APPLIED_KEY);
  if (raw === null) return {};
  const decoded = decodeApplied(raw);
  if (decoded._tag === "None") throw new Error(`${APPLIED_KEY} holds an invalid value.`);
  return decoded.value;
}

export function writeAppliedClientSettings(applied: AppliedSharedSettings): void {
  globalThis.localStorage.setItem(APPLIED_KEY, JSON.stringify(applied));
}

/**
 * This app saved `values` itself before it shared them. So when they come back from the server,
 * they do not replace a value that this app got since then.
 */
export function rememberAppliedClientSettings(values: SettingValues): void {
  const entries = Object.entries(values).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return;
  writeAppliedClientSettings({
    ...readAppliedClientSettings(),
    ...Object.fromEntries(entries.map(([key, value]) => [key, stableStringify(value)])),
  });
}
