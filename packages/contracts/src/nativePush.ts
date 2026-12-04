/**
 * Fork: native push from a T3 server to the fork Android APK through FCM. The phone registers its
 * FCM token and a key of its own with each server. The server encrypts each message with that key.
 */
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const NativePushDeviceInput = Schema.Struct({
  /** A random id that the phone keeps until it turns notifications off. */
  deviceId: TrimmedNonEmptyString,
});
export type NativePushDeviceInput = typeof NativePushDeviceInput.Type;

export const NativePushRegisterInput = Schema.Struct({
  ...NativePushDeviceInput.fields,
  /** The FCM registration token of the app. */
  token: TrimmedNonEmptyString,
  /** A 256-bit AES-GCM key as base64. Only the phone and the servers that it registers with know it. */
  key: TrimmedNonEmptyString,
});
export type NativePushRegisterInput = typeof NativePushRegisterInput.Type;

/**
 * `gone`: FCM no longer knows the token, and the server removed the device. `no-key`: the server
 * has no FCM service account (`t3 native-push set-key`).
 */
export const NativePushTestResult = Schema.Struct({
  result: Schema.Literals(["delivered", "gone", "unknown-device", "no-key"]),
});
export type NativePushTestResult = typeof NativePushTestResult.Type;

export class NativePushError extends Schema.TaggedError<NativePushError>()("NativePushError", {
  operation: Schema.Literals(["register", "save-devices", "authorize", "send"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return `Native push could not ${this.operation.replace("-", " ")}: ${this.detail}`;
  }
}
