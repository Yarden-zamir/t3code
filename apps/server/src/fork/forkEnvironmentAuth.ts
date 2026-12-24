/**
 * Fork parts of `EnvironmentAuth`: the kitshn Access login and the trusted peer origins. `EnvironmentAuth.ts` keeps one-line hooks into this file.
 */
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  type AuthPairingCredentialResult,
} from "@t3tools/contracts/auth";
import {
  MACHINE_LEVEL_LINK_ACCESS,
  MachineId,
  machineSessionSubject,
} from "@t3tools/contracts/machineMap";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- PKCE needs a sync S256 hash of the verifier.
import * as NodeCrypto from "node:crypto";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import {
  type EnvironmentAuth,
  isServerAuthCredentialError,
  type ServerAuthInternalError,
} from "../auth/EnvironmentAuth.ts";
import type { ManagedPolicyRefusedError } from "../policy/managedLimits.ts";
import { machineLabel } from "./kitshn/displayName.ts";
import { appLevel, appLevelScopes } from "./kitshn/kitshnGrantRules.ts";
import {
  type AccessVisitor,
  isGrantSubject,
  KitshnGrants,
  KITSHN_SESSION_SUBJECT_PREFIX,
} from "./kitshn/KitshnGrants.ts";

type Grants = Option.Option<KitshnGrants["Service"]>;

/** MM-1311: the pages of linked machines are trusted like the explicit list (K-1609). */
export const withPeerOrigins = (
  trustedOrigins: ReadonlySet<string>,
  grants: Grants,
): Pick<ReadonlySet<string>, "has"> => ({
  has: (origin) =>
    trustedOrigins.has(origin) || (Option.isSome(grants) && grants.value.trustsPeerOrigin(origin)),
});

/**
 * A one-use pairing credential for a request whose kitshn visitor holds a level on the T3
 * card, or undefined. Another machine gets the session `machine:<id>`; a person or device
 * `kitshn:<type>:<id>`. Without kitshn 3 there is no Access login.
 */
export type IssueCloudflareAccessPairingCredential = (
  request: HttpServerRequest.HttpServerRequest,
  /** An S256 PKCE challenge: then only its verifier can spend the code. */
  codeChallenge?: string,
) => Effect.Effect<
  /** `unavailable`: kitshn did not answer, for example right after sleep, so a retry can work. */
  AuthPairingCredentialResult | "unavailable" | undefined,
  ServerAuthInternalError
>;

/**
 * A PKCE challenge lives in the pairing link's `proof_key_thumbprint`, whose spend compares it
 * like a DPoP thumbprint. The `pkce:` prefix keeps it apart from real thumbprints.
 */
const pkceBindingKey = (challenge: string) => `pkce:${challenge}`;

export interface ExchangeBinding {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly codeVerifier?: string;
}

/** The binding key a `code_verifier` proves (RFC 7636 S256). */
export const pkceBindingKeyOfVerifier = (verifier: string) =>
  pkceBindingKey(NodeCrypto.createHash("sha256").update(verifier).digest("base64url"));

/** The session subject an Access pairing credential gets for this visitor. */
const visitorSessionSubject = ({ subject }: AccessVisitor) =>
  subject.type === "machine"
    ? machineSessionSubject(MachineId.make(subject.id))
    : `${KITSHN_SESSION_SUBJECT_PREFIX}${subject.type}:${subject.id}`;

/**
 * A pairing credential minted for a kitshn visitor is spent only by a request from that same
 * visitor, so a code copied out of a transcript is useless elsewhere. Other credentials pass.
 */
export const accessExchangeSubjectGuard = (
  grants: Grants,
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<(subject: string) => boolean> =>
  Option.isNone(grants)
    ? Effect.succeed((subject) => !isGrantSubject(subject))
    : grants.value.visitor(request).pipe(
        Effect.map((result) => {
          const own = result._tag === "visitor" ? visitorSessionSubject(result.visitor) : null;
          return (subject: string) => !isGrantSubject(subject) || subject === own;
        }),
      );

export const makeIssueCloudflareAccessPairingCredential = (input: {
  readonly kitshnGrants: Grants;
  readonly issuePairingCredentialForSubject: (grant: {
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly subject: string;
    readonly label?: string;
    readonly ttl: Duration.Duration;
    readonly proofKeyThumbprint?: string;
  }) => Effect.Effect<
    AuthPairingCredentialResult,
    ServerAuthInternalError | ManagedPolicyRefusedError
  >;
}): IssueCloudflareAccessPairingCredential => {
  const { kitshnGrants, issuePairingCredentialForSubject } = input;

  const kitshnCredential = Effect.fn("EnvironmentAuth.kitshnCredential")(function* (
    visitor: AccessVisitor,
    codeChallenge: string | undefined,
  ) {
    const level = appLevel(visitor.levels);
    if (level === null) return undefined;
    const { subject } = visitor;
    return yield* issuePairingCredentialForSubject({
      scopes: appLevelScopes(level),
      subject: visitorSessionSubject(visitor),
      ...(subject.type === "machine"
        ? { label: machineLabel(subject.name) }
        : {
            label: `kitshn ${subject.name ?? (subject.type === "device" ? "device" : "member")}`,
          }),
      ttl: Duration.minutes(2),
      ...(codeChallenge === undefined ? {} : { proofKeyThumbprint: pkceBindingKey(codeChallenge) }),
    }).pipe(
      // A managed policy without remote clients has no Access login.
      Effect.catchTags({
        ManagedPolicyRefusedError: () => Effect.undefined,
      }),
    );
  });

  return (request, codeChallenge) =>
    Option.isNone(kitshnGrants)
      ? Effect.undefined
      : kitshnGrants.value.visitor(request).pipe(
          Effect.flatMap((result): ReturnType<IssueCloudflareAccessPairingCredential> => {
            if (result._tag === "visitor") return kitshnCredential(result.visitor, codeChallenge);
            const unavailable = result._tag === "refused" && result.code === "unavailable";
            return Effect.succeed(unavailable ? "unavailable" : undefined);
          }),
          Effect.withSpan("EnvironmentAuth.issueCloudflareAccessPairingCredential"),
        );
};

/**
 * MM-1307 on kitshn: the MCP client of another machine's session: its kitshn subject is that
 * machine, with the link access of its level on the T3 card. Bearer tokens only.
 */
export const kitshnMachineMcpClient = Effect.fn("kitshnMachineMcpClient")(function* (
  request: HttpServerRequest.HttpServerRequest,
  session: {
    readonly subject: string;
    readonly method: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  },
) {
  const grants = yield* Effect.serviceOption(KitshnGrants);
  if (Option.isNone(grants) || session.method !== "bearer-access-token") return undefined;
  const result = yield* grants.value.visitor(request);
  if (result._tag !== "visitor" || result.visitor.subject.type !== "machine") return undefined;
  const machineId = MachineId.make(result.visitor.subject.id);
  if (session.subject !== machineSessionSubject(machineId)) return undefined;
  const app = appLevel(result.visitor.levels);
  if (app === null) return undefined;
  return {
    sessionId: machineSessionSubject(machineId),
    label: machineLabel(result.visitor.subject.name),
    access: session.scopes.includes(AuthOrchestrationOperateScope)
      ? MACHINE_LEVEL_LINK_ACCESS[app]
      : ("read-only" as const),
    peerLink: true as const,
    machineId,
  };
});

type LinkAuth = Pick<
  EnvironmentAuth["Service"],
  "authenticateMcpClient" | "authenticateHttpRequest"
>;

/** The client of `kitshnMachineMcpClient`, or `error` when the request holds no such session. */
export const kitshnMachineClientOr = <E>(
  auth: LinkAuth,
  request: HttpServerRequest.HttpServerRequest,
  error: E,
) =>
  auth.authenticateHttpRequest(request).pipe(
    Effect.flatMap((session) => kitshnMachineMcpClient(request, session)),
    Effect.filterOrFail(
      (client) => client !== undefined,
      () => error,
    ),
  );

/**
 * The client of a link route (`/mcp`, the linked-thread routes): a link's MCP client session, or
 * on kitshn the session of another machine (MM-1307). A forwarded app token is neither.
 */
export const authenticateLinkClient = (
  auth: LinkAuth,
  request: HttpServerRequest.HttpServerRequest,
) =>
  auth
    .authenticateMcpClient(request)
    .pipe(
      Effect.catchIf(isServerAuthCredentialError, (error) =>
        kitshnMachineClientOr(auth, request, error),
      ),
    );

/**
 * MM-922: whether the request holds another machine's kitshn session, which must not mint a
 * pairing that outlives its grant.
 */
export const isKitshnMachineSession = (
  auth: LinkAuth,
  request: HttpServerRequest.HttpServerRequest,
) =>
  kitshnMachineClientOr(auth, request, undefined).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
