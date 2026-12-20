/**
 * Fork parts of `EnvironmentAuth`: the kitshn Access login and the trusted peer origins. `EnvironmentAuth.ts` keeps one-line hooks into this file.
 */
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  type AuthPairingCredentialResult,
  MACHINE_LEVEL_LINK_ACCESS,
  MachineId,
  machineSessionSubject,
} from "@t3tools/contracts";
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
) => Effect.Effect<AuthPairingCredentialResult | undefined, ServerAuthInternalError>;

export const makeIssueCloudflareAccessPairingCredential = (input: {
  readonly kitshnGrants: Grants;
  readonly issuePairingCredentialForSubject: (grant: {
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly subject: string;
    readonly label?: string;
    readonly ttl: Duration.Duration;
  }) => Effect.Effect<
    AuthPairingCredentialResult,
    ServerAuthInternalError | ManagedPolicyRefusedError
  >;
}): IssueCloudflareAccessPairingCredential => {
  const { kitshnGrants, issuePairingCredentialForSubject } = input;

  const kitshnCredential = Effect.fn("EnvironmentAuth.kitshnCredential")(function* (
    visitor: AccessVisitor,
  ) {
    const level = appLevel(visitor.levels);
    if (level === null) return undefined;
    const { subject } = visitor;
    return yield* issuePairingCredentialForSubject({
      scopes: appLevelScopes(level),
      ...(subject.type === "machine"
        ? {
            subject: machineSessionSubject(MachineId.make(subject.id)),
            label: machineLabel(subject.name),
          }
        : {
            subject: `${KITSHN_SESSION_SUBJECT_PREFIX}${subject.type}:${subject.id}`,
            label: `kitshn ${subject.name ?? (subject.type === "device" ? "device" : "member")}`,
          }),
      ttl: Duration.minutes(2),
    }).pipe(
      // A managed policy without remote clients has no Access login.
      Effect.catchTags({
        ManagedPolicyRefusedError: () => Effect.undefined,
      }),
    );
  });

  return (request) =>
    Option.isNone(kitshnGrants)
      ? Effect.undefined
      : kitshnGrants.value.visitor(request).pipe(
          Effect.flatMap((result) =>
            result._tag === "visitor" ? kitshnCredential(result.visitor) : Effect.undefined,
          ),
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
