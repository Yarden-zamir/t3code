/**
 * Fork: this server as a client of other machines through kitshn links (kitshn 3 Path A): a link to
 * B holds while the peer list of the daemon has B's card. Calls go through the daemon's link proxy
 * (`/<cardId>/<path>` on `link.sock`), which adds this machine's token. Upstream `PeerLinks` and
 * `PeerMcpClient` run over the links. Commands on B go through kitshn instead (`kitshn run`).
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- PKCE needs a sync S256 hash of the verifier.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";

import {
  ARROW_LINK_NO_EXPIRY,
  MACHINE_LEVEL_LINK_ACCESS,
  MachineId,
} from "@t3tools/contracts/machineMap";
import {
  AuthAccessTokenResult,
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  type AuthMcpClientAccess,
  AuthPairingCredentialResult,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ExecutionEnvironmentCapabilities,
  ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts/environment";
import { type PeerLink, PeerLinkError, type PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as UndiciModule from "undici";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as PeerMcpClient from "../../peer/PeerMcpClient.ts";

import { base64UrlEncode } from "../../auth/utils.ts";
import {
  cap,
  encodeForwarded,
  FORWARD_PREFIX,
  type Delegation,
} from "../kitshn/KitshnMcpGrants.ts";
import { displayName, machineLabel } from "../kitshn/displayName.ts";
import type * as KitshnConnection from "../kitshn/KitshnConnection.ts";
import * as KitshnGrants from "../kitshn/KitshnGrants.ts";
import { appLevelOf, hostOrigin, isT3Card } from "../kitshn/kitshnGrantRules.ts";
import * as KitshnProvider from "../kitshn/KitshnProvider.ts";
import {
  CLI_LOCAL_USER_REFUSAL,
  isCliLocalUser,
  isMachineRequestNamespace,
  MANUAL_LINK_REFUSAL,
  LINKS_UNKNOWN,
  NO_LINK,
} from "./machineAccess.ts";

// undici is external to the CLI bundle; a Node single-executable loads it from disk only with require.
const Undici = NodeModule.createRequire(import.meta.url)("undici") as typeof UndiciModule;

// One dispatcher per proxy path: a Unix socket, or a named pipe on Windows.
const dispatchers = new Map<string, UndiciModule.Agent>();
const dispatcherFor = (socketPath: string) => {
  let agent = dispatchers.get(socketPath);
  if (agent === undefined) {
    agent = new Undici.Agent({ connect: { socketPath } });
    dispatchers.set(socketPath, agent);
  }
  return agent;
};

/**
 * A client that sends each request through a Unix socket or named pipe (the kitshn link proxy). It
 * calls undici with the dispatcher itself, so no `Fetch` or `RequestInit` from the fiber context can
 * replace it: in the desktop server, the context-based setup sent `http://link/...` to DNS.
 */
export const socketClient = (socketPath: string) =>
  HttpClient.make((request, url, signal) =>
    Effect.tryPromise({
      try: () =>
        Undici.fetch(url, {
          method: request.method,
          redirect: "error",
          headers: request.headers,
          ...(request.body._tag === "Uint8Array" || request.body._tag === "Raw"
            ? { body: request.body.body as NonNullable<UndiciModule.RequestInit["body"]> }
            : {}),
          signal,
          dispatcher: dispatcherFor(socketPath),
        }),
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        }),
    }).pipe(
      Effect.map((response) =>
        HttpClientResponse.fromWeb(request, response as unknown as globalThis.Response),
      ),
    ),
  );

const REQUEST_TIMEOUT = Duration.seconds(15);
// Short, as the probe of upstream `PeerLinks.resolve`: a linked machine answers its descriptor fast.
const DESCRIPTOR_TIMEOUT = Duration.seconds(5);
const NO_EXPIRY = DateTime.makeUnsafe(ARROW_LINK_NO_EXPIRY);

/**
 * K-1609, K-1610: the tool that a link call is for. The link proxy records it from the
 * `Kitshn-Audit-Name` header and drops the header; the call never names its arguments.
 */
export const KitshnAuditName = Context.Reference<string | undefined>(
  "t3/fork/machineMap/KitshnAuditName",
  { defaultValue: () => undefined },
);
const AUDIT_NAME_HEADER = "kitshn-audit-name";

/** A link call with the tool name that `KitshnAuditName` holds, if any. */
export const withAuditName = Effect.fnUntraced(function* (
  request: HttpClientRequest.HttpClientRequest,
) {
  const name = yield* KitshnAuditName;
  return name === undefined
    ? request
    : HttpClientRequest.setHeader(request, AUDIT_NAME_HEADER, name);
});

interface PeerSession {
  readonly accessToken: string;
}

/** MM-1907: a machine whose threads this machine can read, for the `@` menu of its clients. */
export interface ReadableEnvironment {
  readonly environmentId: EnvironmentId;
  readonly machineId: MachineId;
  readonly name: string;
}

export class MachinePeers extends Context.Service<
  MachinePeers,
  {
    /** MM-1907: the linked machines that answer now, with their environment ids. */
    readonly readableEnvironments: Effect.Effect<ReadonlyArray<ReadableEnvironment>>;
    /** MM-1922: the machine that answered as this environment id, once a lookup reached it. */
    readonly machineOf: (environmentId: EnvironmentId) => MachineId | undefined;
  }
>()("t3/fork/machineMap/MachinePeers") {}

/** One link: a peer card of another machine. */
export interface LinkTarget {
  readonly machine: { readonly id: MachineId; readonly name: string };
  /** The link proxy address of the card, `/<cardId>`, on the daemon's link socket. */
  readonly origin: string;
  /** Where a client reaches the machine itself: the socket address is this server's only. */
  readonly urls: ReadonlyArray<string>;
  readonly access: AuthMcpClientAccess;
}

const targetGrant = (app: Delegation, target: LinkTarget) =>
  app.targets.find(
    (g) =>
      g.placeId === target.machine.id &&
      target.origin === "http://link/" + encodeURIComponent(g.cardId),
  );
const currentApp = Effect.serviceOption(McpInvocationContext.McpInvocationContext).pipe(
  Effect.map((scope) => Option.getOrUndefined(scope)?.client?.delegation),
);

/**
 * One link per T3 app card in reach, with the link access of this machine's level on it (MM-302).
 * The address stands in when the daemon has no machine name.
 */
export const linkTargets = (
  peers: ReadonlyArray<KitshnConnection.Peer>,
): ReadonlyArray<LinkTarget> =>
  peers.flatMap((peer) =>
    !isT3Card(peer) || peer.level === undefined
      ? []
      : [
          {
            machine: {
              id: MachineId.make(peer.machineId),
              name: displayName(peer.machineName, peer.machineId) ?? peer.address,
            },
            origin: `http://link/${encodeURIComponent(peer.cardId)}`,
            urls: [hostOrigin(peer.address) ?? []].flat(),
            access: MACHINE_LEVEL_LINK_ACCESS[appLevelOf(peer.level)],
          },
        ],
  );

/**
 * Upstream's client over the kitshn links. `Layer.fresh`: the orchestration runtime builds
 * `PeerMcpClient.layer` too, over its database links, and layers memoize by reference. Without it,
 * whichever client was built first answers here, and the runtime's knows no kitshn machine.
 */
export const peerMcpClientLayer = (
  peerLinks: PeerLinks.PeerLinks["Service"],
  httpClient: HttpClient.HttpClient,
) =>
  Layer.fresh(PeerMcpClient.layer).pipe(
    Layer.provide(Layer.succeed(PeerLinks.PeerLinks, peerLinks)),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, httpClient)),
  );

/** What the descriptor of a linked machine says. */
interface PeerIdentity {
  readonly environmentId: EnvironmentId;
  /** MM-1904: it narrows a linked caller to `T3-Mode-Limit` and fences its work. */
  readonly holdsLimits: boolean;
  readonly capabilities: ExecutionEnvironmentCapabilities;
}

interface Link extends PeerIdentity {
  readonly target: LinkTarget;
  readonly answered: boolean;
}

/**
 * MM-1921: the environment id of a link whose machine has not answered since this server started.
 * It only names the link in the list: `resolve` never sends work with it.
 */
const UNANSWERED_ID_PREFIX = "machine:";
const unansweredEnvironmentId = (machine: MachineId) =>
  EnvironmentId.make(`${UNANSWERED_ID_PREFIX}${machine}`);
const machineOfUnanswered = (environmentId: EnvironmentId) =>
  environmentId.startsWith(UNANSWERED_ID_PREFIX)
    ? MachineId.make(environmentId.slice(UNANSWERED_ID_PREFIX.length))
    : undefined;
const notAnswered = (target: LinkTarget) =>
  `${target.machine.name} has not answered since this server started. It may be offline, or run a T3 Code version without kitshn links.`;

const describeFailure = (cause: unknown): string => {
  if (HttpClientError.isHttpClientError(cause)) {
    return cause.response === undefined ? cause.reason._tag : `HTTP ${cause.response.status}`;
  }
  return Predicate.isTagged(cause, "TimeoutError") ? "timed out" : "unexpected response";
};

const make = Effect.gen(function* () {
  const provider = yield* KitshnProvider.KitshnProvider;
  const grants = yield* KitshnGrants.KitshnGrants;
  // One session per linked machine. B ends it when the grants of this machine change (K-706);
  // the link client then pairs again once.
  const sessions = new Map<string, PeerSession>();
  const identities = new Map<string, PeerIdentity>();
  const machineOfEnvironment = new Map<EnvironmentId, MachineId>();
  let lastLinks: ReadonlyArray<Link> = [];
  const firstSeen = new Map<EnvironmentId, DateTime.Utc>();
  const outcomes = new Map<
    EnvironmentId,
    { readonly lastReachedAt: DateTime.Utc | null; readonly lastError: string | null }
  >();

  /**
   * The peers and the link proxy now; no proxy means no links, not an error. `known` is false while
   * the daemon is gone or its list is empty: a daemon whose kitshn policy ended pushes an empty one.
   * While the daemon restarts this is the last list, for names only; a call reads `settled`.
   */
  const current = Effect.all([provider.state.pipe(Stream.runHead), provider.linkSocket]).pipe(
    Effect.map(([state, socket]) =>
      socket === null || Option.isNone(state)
        ? { targets: [] as ReadonlyArray<LinkTarget>, socket: null, known: false }
        : {
            targets: linkTargets(state.value.peers),
            socket,
            known: state.value.peers.length > 0,
          },
    ),
  );

  /** The same, from the daemon that answers now: during a restart it waits for the new list. */
  const settled = provider.settled.pipe(Effect.andThen(current));

  /** Sends a request through the link proxy of the current socket. */
  const viaProxy = (request: HttpClientRequest.HttpClientRequest) =>
    settled.pipe(
      Effect.flatMap(({ socket }) =>
        socket === null
          ? Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  description: "This machine has no kitshn link proxy.",
                }),
              }),
            )
          : withAuditName(request).pipe(Effect.flatMap(socketClient(socket).execute)),
      ),
    );

  const selfLabel = grants.machine.pipe(Effect.map((machine) => machineLabel(machine?.name)));

  const pair = Effect.fn("MachinePeers.pair")(function* (target: LinkTarget) {
    // Only this verifier can spend the code, so a copy of it is useless. Older peers ignore it.
    const verifier =
      identities.get(target.machine.id)?.capabilities.pairingExchangeChallenge === true
        ? NodeCrypto.randomBytes(32).toString("base64url")
        : undefined;
    const credential = yield* HttpClientRequest.post(
      `${target.origin}/api/auth/cloudflare-access/pairing-credential`,
      verifier === undefined
        ? {}
        : {
            urlParams: {
              code_challenge: NodeCrypto.createHash("sha256").update(verifier).digest("base64url"),
            },
          },
    ).pipe(
      viaProxy,
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(AuthPairingCredentialResult)),
      Effect.timeout(REQUEST_TIMEOUT),
    );
    const exchanged = yield* HttpClientRequest.post(`${target.origin}/oauth/token`).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: AuthTokenExchangeGrantType,
        subject_token: credential.credential,
        subject_token_type: AuthEnvironmentBootstrapTokenType,
        requested_token_type: AuthAccessTokenType,
        client_label: yield* selfLabel,
        client_device_type: "bot",
        ...(verifier === undefined ? {} : { code_verifier: verifier }),
      }),
      viaProxy,
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(AuthAccessTokenResult)),
      Effect.timeout(REQUEST_TIMEOUT),
    );
    const session: PeerSession = { accessToken: exchanged.access_token };
    sessions.set(target.machine.id, session);
    return session;
  });

  const identityOf = Effect.fn("MachinePeers.identityOf")(function* (target: LinkTarget) {
    const descriptor = yield* HttpClientRequest.get(
      `${target.origin}/.well-known/t3/environment`,
    ).pipe(
      viaProxy,
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)),
      Effect.timeout(DESCRIPTOR_TIMEOUT),
    );
    const identity: PeerIdentity = {
      environmentId: descriptor.environmentId,
      holdsLimits:
        descriptor.capabilities.mcpModeLimitHeader === true &&
        descriptor.capabilities.linkFence === true,
      capabilities: descriptor.capabilities,
    };
    identities.set(target.machine.id, identity);
    machineOfEnvironment.set(identity.environmentId, target.machine.id);
    return identity;
  });

  /** The links now. `refresh` asks each machine for its environment id again. */
  const looks = Effect.fn("MachinePeers.looks")(function* (refresh: boolean) {
    const { targets: all, known } = yield* refresh ? settled : current;
    const app = yield* currentApp;
    const targets =
      app === undefined
        ? all
        : (yield* app.current)
          ? all
              .filter((t) => targetGrant(app, t) !== undefined)
              .map((t) => ({ ...t, access: cap(t.access, app.access) }))
          : [];
    const looked = yield* Effect.forEach(
      targets,
      (target) => {
        const cached = identities.get(target.machine.id);
        const probe =
          cached !== undefined && !refresh
            ? Effect.succeedSome(cached)
            : identityOf(target).pipe(Effect.option);
        return probe.pipe(
          Effect.map((found) => {
            const identity = Option.getOrUndefined(found) ?? cached;
            return {
              target,
              link:
                identity === undefined
                  ? undefined
                  : ({ ...identity, target, answered: Option.isSome(found) } satisfies Link),
            };
          }),
        );
      },
      { concurrency: "unbounded" },
    );
    const links = looked.flatMap(({ link }) =>
      link === undefined ||
      (app &&
        (!link.answered || !link.holdsLimits || link.capabilities.kitshnMcpDelegation !== true))
        ? []
        : [link],
    );
    // A link that came back: the error of its absence is stale.
    for (const link of links) {
      const outcome = outcomes.get(link.environmentId);
      if (
        !lastLinks.some((last) => last.environmentId === link.environmentId) &&
        outcome !== undefined &&
        outcome.lastError !== null
      ) {
        outcomes.set(link.environmentId, { ...outcome, lastError: null });
      }
    }
    if (!app) lastLinks = links;
    return {
      known,
      links,
      unanswered: app
        ? []
        : looked.flatMap(({ target, link }) => (link === undefined ? [target] : [])),
    };
  });

  const toPeerLink = Effect.fn("MachinePeers.toPeerLink")(function* (
    environmentId: EnvironmentId,
    target: LinkTarget,
  ) {
    const now = yield* DateTime.now;
    const linkedAt = firstSeen.get(environmentId) ?? now;
    firstSeen.set(environmentId, linkedAt);
    const outcome = outcomes.get(environmentId);
    return {
      environmentId,
      label: target.machine.name,
      urls: [...target.urls],
      access: target.access,
      linkedAt,
      expiresAt: NO_EXPIRY,
      lastReachedAt: outcome?.lastReachedAt ?? null,
      lastError: outcome?.lastError ?? null,
    } satisfies PeerLink;
  });

  /** The link that a caller acts on: its access must be what the daemon says now. */
  const findLink = Effect.fn("MachinePeers.findLink")(function* (environmentId: EnvironmentId) {
    yield* provider.settled;
    const cached = yield* looks(false);
    const found = cached.links.find((link) => link.environmentId === environmentId);
    if (found !== undefined) return { ...cached, found };
    const fresh = yield* looks(true);
    return { ...fresh, found: fresh.links.find((link) => link.environmentId === environmentId) };
  });

  const manualRefused = Effect.fail(
    new PeerLinkError({ reason: "incompatible", message: MANUAL_LINK_REFUSAL }),
  );
  const linkError = (reason: PeerLinkError["reason"], message: string) =>
    new PeerLinkError({ reason, message });
  // `unknown_link` fails a delegated task for good, so only a list from kitshn may say it.
  const linksUnknown = linkError("unreachable", LINKS_UNKNOWN);

  const listLinks = Effect.gen(function* () {
    const looked = yield* looks(true);
    const linked = yield* Effect.forEach(looked.links, (link) =>
      toPeerLink(link.environmentId, link.target).pipe(
        Effect.map((peerLink): PeerLinkSummary => ({
          ...peerLink,
          status: link.answered ? "reachable" : "unreachable",
        })),
      ),
    );
    const unanswered = yield* Effect.forEach(looked.unanswered, (target) =>
      toPeerLink(unansweredEnvironmentId(target.machine.id), target).pipe(
        Effect.map((peerLink): PeerLinkSummary => ({
          ...peerLink,
          lastError: notAnswered(target),
          status: "unreachable",
        })),
      ),
    );
    return [...linked, ...unanswered];
  }).pipe(Effect.withSpan("MachinePeers.listLinks"));

  const peerLinks = PeerLinks.PeerLinks.of({
    link: Effect.fn("MachinePeers.link")(function () {
      return manualRefused;
    }),
    linkUnlessLinked: Effect.fn("MachinePeers.linkUnlessLinked")(function () {
      return manualRefused;
    }),
    unlink: Effect.fn("MachinePeers.unlink")(function () {
      return manualRefused;
    }),
    list: listLinks,
    summary: Effect.fn("MachinePeers.linkSummary")(function (environmentId) {
      return listLinks.pipe(
        Effect.map((links) =>
          Option.fromUndefinedOr(links.find((link) => link.environmentId === environmentId)),
        ),
      );
    }),
    // Known identities only: a machine not seen yet is asked once, as `findLink` does.
    names: looks(false).pipe(
      Effect.flatMap(({ links }) =>
        Effect.forEach(links, (link) =>
          toPeerLink(link.environmentId, link.target).pipe(
            Effect.map((peerLink) => ({
              environmentId: peerLink.environmentId,
              label: peerLink.label,
            })),
          ),
        ),
      ),
      Effect.withSpan("MachinePeers.linkNames"),
    ),
    get: Effect.fn("MachinePeers.getLink")(function (environmentId) {
      return findLink(environmentId).pipe(
        Effect.flatMap(({ found }) =>
          found === undefined
            ? Effect.succeedNone
            : Effect.asSome(toPeerLink(found.environmentId, found.target)),
        ),
      );
    }),
    resolve: Effect.fn("MachinePeers.resolveLink")(function* (environmentId) {
      // MM-1904: a session of another machine never lends it the links of this machine.
      const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
      if (Option.isSome(scope) && isMachineRequestNamespace(scope.value.requestNamespace)) {
        return yield* linkError(
          "incompatible",
          "Work from another machine cannot use the links of this machine.",
        );
      }
      // MM-1920: the local-user session of the CLI has no thread limits to send along.
      if (Option.isSome(scope) && isCliLocalUser(scope.value)) {
        return yield* linkError("incompatible", CLI_LOCAL_USER_REFUSAL);
      }
      const unansweredMachine = machineOfUnanswered(environmentId);
      if (unansweredMachine !== undefined) {
        const fresh = yield* looks(true);
        const answered = fresh.links.find((link) => link.target.machine.id === unansweredMachine);
        const waiting = fresh.unanswered.find((target) => target.machine.id === unansweredMachine);
        return yield* answered !== undefined
          ? linkError(
              "unknown_link",
              `${answered.target.machine.name} answers now as ${answered.environmentId}. Use that environmentId.`,
            )
          : waiting !== undefined
            ? linkError("unreachable", notAnswered(waiting))
            : fresh.known
              ? linkError("unknown_link", `${environmentId}: ${NO_LINK}`)
              : linksUnknown;
      }
      const looked = yield* findLink(environmentId);
      if (looked.found === undefined) {
        const latest = yield* current;
        if (!looked.known || !latest.known) return yield* linksUnknown;
        if (yield* currentApp)
          return yield* linkError(
            "unknown_link",
            "This app has no available link to that machine.",
          );
        const machine = machineOfEnvironment.get(environmentId);
        // With no machine known for this id, any listed machine that never answered can be it.
        const linked = latest.targets.some((target) =>
          machine === undefined
            ? !identities.has(target.machine.id)
            : target.machine.id === machine,
        );
        return yield* linked
          ? linkError(
              "unreachable",
              `No linked machine answers as ${environmentId} now. A machine may be offline.`,
            )
          : linkError("unknown_link", `${environmentId}: ${NO_LINK}`);
      }
      const { target } = looked.found;
      // The session goes only to a machine that answers as this id now, with the limits held.
      const now = yield* identityOf(target).pipe(Effect.option);
      if (Option.isNone(now) || now.value.environmentId !== environmentId) {
        return yield* linkError(
          "unreachable",
          `${target.machine.name} does not answer as ${environmentId} now.`,
        );
      }
      if (
        !now.value.holdsLimits ||
        ((yield* currentApp) && now.value.capabilities.kitshnMcpDelegation !== true)
      ) {
        return yield* linkError(
          "incompatible",
          `${target.machine.name} runs a T3 Code version that cannot keep the limits of an agent from another machine. Update it.`,
        );
      }
      const session =
        sessions.get(target.machine.id) ??
        (yield* pair(target).pipe(
          Effect.mapError((cause) => {
            const detail = describeFailure(cause);
            return detail === "HTTP 401" || detail === "HTTP 403"
              ? linkError(
                  "pairing_rejected",
                  `${target.machine.name} refused the pairing: ${detail}.`,
                )
              : linkError("unreachable", `${target.machine.name} did not answer: ${detail}.`);
          }),
        ));
      return {
        link: yield* toPeerLink(looked.found.environmentId, target),
        url: target.origin,
        token: session.accessToken,
        capabilities: now.value.capabilities,
        httpClient: linkHttpClient,
      };
    }),
    recordOutcome: Effect.fn("MachinePeers.recordOutcome")(function (environmentId, outcome) {
      return DateTime.now.pipe(
        Effect.map((now) => {
          const previous = outcomes.get(environmentId);
          outcomes.set(
            environmentId,
            outcome.error === null
              ? { lastReachedAt: now, lastError: null }
              : { lastReachedAt: previous?.lastReachedAt ?? null, lastError: outcome.error },
          );
        }),
      );
    }),
    // A kitshn link has no expiry here: its arrow decides how long it lasts.
    recordExpiry: Effect.fn("MachinePeers.recordExpiry")(function () {
      return Effect.void;
    }),
  });

  /**
   * The client of `PeerMcpClient`: link calls go through the proxy with the session. B ends the
   * session when this machine's grants change, so a 401 pairs again and retries once.
   */
  const linkHttpClient = HttpClient.make((request) =>
    Effect.gen(function* () {
      const app = yield* currentApp;
      const refused = (description: string) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description }),
        });
      const target = app
        ? (yield* settled).targets.find((t) => request.url === t.origin + "/mcp")
        : lastLinks.find((link) => request.url.startsWith(link.target.origin + "/"))?.target;
      if (!target) {
        if (app) return yield* refused("This app no longer has a link to that machine.");
        return yield* viaProxy(request);
      }
      const send = Effect.fn("MachinePeers.send")(function* (session: PeerSession | undefined) {
        if (!app)
          return yield* viaProxy(
            session === undefined
              ? request
              : HttpClientRequest.setHeader(
                  request,
                  "authorization",
                  "Bearer " + session.accessToken,
                ),
          );
        // Recheck both grants on retry. An app must never use the bare machine session.
        const grant = targetGrant(app, target);
        if (!grant || !session || !(yield* app.current))
          return yield* refused("This app no longer has a link to that machine.");
        const identity = base64UrlEncode(
          encodeForwarded({ ...app.identity, placeId: grant.placeId, cardId: grant.cardId }),
        );
        return yield* viaProxy(
          HttpClientRequest.setHeader(
            request,
            "authorization",
            "Bearer " + FORWARD_PREFIX + identity + "." + session.accessToken,
          ),
        );
      });
      const session = sessions.get(target.machine.id);
      const response = yield* send(session);
      if (response.status !== 401) return response;
      if (app && !(yield* app.current))
        return yield* refused("This app no longer has a link to that machine.");
      if (sessions.get(target.machine.id) === session) sessions.delete(target.machine.id);
      const renewed =
        sessions.get(target.machine.id) ??
        (yield* pair(target).pipe(
          Effect.mapError((cause) =>
            refused(`${target.machine.name} refused to pair again: ${describeFailure(cause)}`),
          ),
        ));
      const again = yield* send(renewed);
      return again.status === 401
        ? yield* refused(`${target.machine.name} refused this machine after it paired again`)
        : again;
    }),
  );

  const peerMcp = Context.get(
    yield* Layer.build(peerMcpClientLayer(peerLinks, linkHttpClient)),
    PeerMcpClient.PeerMcpClient,
  );

  const readableEnvironments: MachinePeers["Service"]["readableEnvironments"] = looks(false).pipe(
    Effect.map(({ links }) =>
      links.map((link) => ({
        environmentId: link.environmentId,
        machineId: link.target.machine.id,
        name: link.target.machine.name,
      })),
    ),
    Effect.withSpan("MachinePeers.readableEnvironments"),
  );

  return Context.make(
    MachinePeers,
    MachinePeers.of({
      readableEnvironments,
      machineOf: (environmentId) => machineOfEnvironment.get(environmentId),
    }),
  ).pipe(
    Context.add(PeerLinks.PeerLinks, peerLinks),
    Context.add(PeerMcpClient.PeerMcpClient, peerMcp),
  );
});

/** `MachinePeers`, and upstream's `PeerLinks` and `PeerMcpClient` over the kitshn links (K-1609). */
export const layer = Layer.effectContext(make);
