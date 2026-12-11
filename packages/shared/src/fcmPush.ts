/**
 * Fork: FCM HTTP v1 from a T3 server to the fork Android APK, with Web Crypto. It mirrors the relay
 * requests (`infra/relay/src/agentActivity/FcmClient.ts`), which stay upstream Effect services.
 * The data is encrypted with a key of the phone, so FCM sees no thread titles.
 */
import * as Schema from "effect/Schema";

/** The service account JSON of the Firebase project, as the Firebase console downloads it. */
export const FcmServiceAccount = Schema.Struct({
  type: Schema.Literal("service_account"),
  project_id: Schema.NonEmptyString,
  client_email: Schema.NonEmptyString,
  private_key: Schema.NonEmptyString,
});
export type FcmServiceAccount = typeof FcmServiceAccount.Type;
export const decodeFcmServiceAccount = Schema.decodeUnknownSync(
  Schema.fromJsonString(FcmServiceAccount),
);

/** The `t3_kind` of an encrypted message. The native `AgentMessagingService` reads it. */
export const ENCRYPTED_PUSH_KIND = "agent_activity_enc";
/** AES-256-GCM key size. */
const PUSH_KEY_BYTES = 32;
const IV_BYTES = 12;
const TOKEN_SECONDS = 3600;
const encoder = new TextEncoder();

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const toBase64Url = (bytes: Uint8Array): string =>
  toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** True for base64 text of a 256-bit key. */
export function isPushKey(keyBase64: string): boolean {
  try {
    return fromBase64(keyBase64).length === PUSH_KEY_BYTES;
  } catch {
    return false;
  }
}

const importPushKey = (keyBase64: string, usage: "encrypt" | "decrypt") =>
  crypto.subtle.importKey("raw", fromBase64(keyBase64), "AES-GCM", false, [usage]);

export interface EncryptedPushData {
  /** Base64 of the random 12-byte IV. */
  readonly iv: string;
  /** Base64 of the AES-GCM output: the cipher text, then the 16-byte tag. */
  readonly ct: string;
}

/** Encrypts the JSON of a data map with AES-256-GCM. */
export async function encryptPushData(
  keyBase64: string,
  data: Readonly<Record<string, string>>,
): Promise<EncryptedPushData> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await importPushKey(keyBase64, "encrypt"),
    encoder.encode(JSON.stringify(data)),
  );
  return { iv: toBase64(iv), ct: toBase64(new Uint8Array(cipher)) };
}

/** The reverse of `encryptPushData`, as the phone does it. Fails on a wrong key. */
export async function decryptPushData(
  keyBase64: string,
  encrypted: EncryptedPushData,
): Promise<Record<string, string>> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(encrypted.iv) },
    await importPushKey(keyBase64, "decrypt"),
    fromBase64(encrypted.ct),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as Record<string, string>;
}

/** The PKCS #8 DER bytes of a PEM private key. */
const pemBytes = (pem: string) =>
  fromBase64(
    pem
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("-----"))
      .join(""),
  );

export interface FcmAccessToken {
  readonly token: string;
  /** Unix seconds. */
  readonly expiresAt: number;
}

/** An OAuth access token for FCM: a JWT signed with RS256, traded at the Google token endpoint. */
export async function fetchFcmAccessToken(
  account: FcmServiceAccount,
  nowSeconds: number,
): Promise<FcmAccessToken> {
  const part = (value: object) => toBase64Url(encoder.encode(JSON.stringify(value)));
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: nowSeconds,
    exp: nowSeconds + TOKEN_SECONDS,
  })}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemBytes(account.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  // oxlint-disable-next-line effecttsgo/global-fetch -- plain Promise code, like webPush.ts.
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${toBase64Url(new Uint8Array(signature))}`,
    }),
  });
  if (!response.ok) {
    throw new Error(
      `The Google token endpoint answered ${response.status}: ${await response.text()}`,
    );
  }
  const body: unknown = await response.json();
  if (
    typeof body !== "object" ||
    body === null ||
    !("access_token" in body) ||
    typeof body.access_token !== "string"
  ) {
    throw new Error("The Google token endpoint gave no access token.");
  }
  const expiresIn =
    "expires_in" in body && typeof body.expires_in === "number" ? body.expires_in : TOKEN_SECONDS;
  return { token: body.access_token, expiresAt: nowSeconds + expiresIn };
}

/**
 * `delivered`; `gone` when FCM no longer knows the device token; `unauthorized` when the access
 * token is no longer valid.
 */
export type FcmSendResult = "delivered" | "gone" | "unauthorized";

/** Sends one high-priority data-only message. Fails on every other answer. */
export async function sendFcmData(input: {
  readonly account: FcmServiceAccount;
  readonly accessToken: string;
  readonly deviceToken: string;
  readonly data: Readonly<Record<string, string>>;
  /** Seconds that FCM keeps the message for an offline phone. */
  readonly ttlSeconds: number;
}): Promise<FcmSendResult> {
  // oxlint-disable-next-line effecttsgo/global-fetch -- plain Promise code, like webPush.ts.
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(input.account.project_id)}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token: input.deviceToken,
          data: input.data,
          android: { priority: "HIGH", ttl: `${input.ttlSeconds}s` },
        },
      }),
    },
  );
  if (response.ok) return "delivered";
  if (response.status === 401) return "unauthorized";
  const text = await response.text();
  if (response.status === 404 || text.includes("UNREGISTERED")) return "gone";
  throw new Error(`FCM answered ${response.status}: ${text}`);
}
