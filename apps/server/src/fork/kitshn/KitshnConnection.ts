/**
 * Fork: the kitshn v3 plugin socket (`plugins.sock`, kitshn `packages/daemon/src/v3/protocol.ts`).
 * `connectSession` speaks the newline-delimited JSON of one connection. `KitshnConnection` shares
 * the live session: `KitshnProvider` owns it, and `KitshnGrants` and `MachinePeers`
 * read it without a dependency on the provider.
 */
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

/** The plugin protocol that T3 speaks. The `register` answer names the daemon's. */
export const KITSHN_PROTOCOL = "3.0.0";
/** T3 is the plugin `t3` (kitshn allowlist); its cards carry the capability `external:t3`. */
const PLUGIN_NAME = "t3";

export const LEVELS = ["view", "use", "control"] as const;
export type Level = (typeof LEVELS)[number];

/**
 * Path A: a card on another machine that this machine reaches, and the address of its exposure.
 * kitshn sends `capabilities` and `level` optional on the wire; a peer without them is no T3 link.
 */
export const Peer = Schema.Struct({
  cardId: Schema.String,
  /** The id of the other machine's `place` card. */
  machineId: Schema.String,
  machineName: Schema.optionalKey(Schema.String),
  address: Schema.String,
  capabilities: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The highest level that this machine holds on the card with no Ask. */
  level: Schema.optionalKey(Schema.Literals(LEVELS)),
});
export type Peer = typeof Peer.Type;

/** `machine` state belongs to this machine; `shared` state to the plugin on every machine. */
export const StateScope = Schema.Literals(["machine", "shared"]);
export type StateScope = typeof StateScope.Type;

/** A tunnel exposure of a card of this plugin: kitshn routes `hostname` to the local port. */
export interface TunnelExposure {
  readonly kind: "tunnel";
  readonly cardId: string;
  readonly hostname: string;
  readonly service: { readonly kind: "port"; readonly port: number };
}

const Caller = Schema.Struct({
  leafId: Schema.String,
  verifier: Schema.String,
  externalId: Schema.String,
});

const ReplyOk = Schema.Struct({
  type: Schema.Literal("reply"),
  id: Schema.String,
  ok: Schema.Literal(true),
  data: Schema.Unknown,
});
const ReplyError = Schema.Struct({
  type: Schema.Literal("reply"),
  id: Schema.String,
  ok: Schema.Literal(false),
  error: Schema.String,
  /** The op error code of kitshn, such as `not-found`, `refused` or `paused`. */
  code: Schema.optionalKey(Schema.String),
});

const Accepted = Schema.Array(Schema.Struct({ cardId: Schema.String, hostname: Schema.String }));
/** The pushes from the daemon. */
export const DaemonEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("exposures-changed"), accepted: Accepted }),
  Schema.Struct({ type: Schema.Literal("reach-changed"), peers: Schema.Array(Peer) }),
  Schema.Struct({
    type: Schema.Literal("op"),
    id: Schema.String,
    op: Schema.String,
    cardId: Schema.NullOr(Schema.String),
    caller: Caller,
    input: Schema.Unknown,
  }),
  Schema.Struct({
    type: Schema.Literal("stream-open"),
    stream: Schema.Int,
    op: Schema.String,
    cardId: Schema.NullOr(Schema.String),
    caller: Caller,
    input: Schema.Unknown,
  }),
  Schema.Struct({ type: Schema.Literal("stream-close"), stream: Schema.Int }),
  Schema.Struct({ type: Schema.Literal("grants-changed"), cardIds: Schema.Array(Schema.String) }),
  /**
   * Each new value of `machineName` and `zone` of `Registered`. The first one comes when T3
   * registered before the daemon connected to kitshn.
   */
  Schema.Struct({
    type: Schema.Literal("machine-changed"),
    machineName: Schema.String,
    zone: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("state"),
    blob: Schema.Unknown,
    rev: Schema.NullOr(Schema.String),
    /** A message without `scope` means `machine`. */
    scope: Schema.optionalKey(StateScope),
  }),
]);
export type DaemonEvent = typeof DaemonEvent.Type;

const decodeDaemonLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([ReplyOk, ReplyError, DaemonEvent])),
);

/**
 * The answer to `register`. It is the value at that moment: `reach-changed` brings each later
 * `peers`, and `machine-changed` each later `machineName` and `zone`.
 */
export const Registered = Schema.Struct({
  protocol: Schema.String,
  linkSocket: Schema.String,
  peers: Schema.Array(Peer),
  /** The id of this machine's `place` card. */
  machineId: Schema.String,
  /** The title of this machine's `place` card; the machine id before the daemon first connected to kitshn. */
  machineName: Schema.String,
  /** The DNS zone of tunnel exposures; null before the daemon first connected to kitshn. */
  zone: Schema.NullOr(Schema.String),
});
export type Registered = typeof Registered.Type;

const Visitor = Schema.Struct({
  leafId: Schema.optionalKey(Schema.String),
  verifier: Schema.Literals(["person", "token", "place"]),
  externalId: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
  passkey: Schema.Boolean,
});
export type Visitor = typeof Visitor.Type;

export const ClientGrant = Schema.Struct({
  memberId: Schema.NonEmptyString,
  entryPlaceId: Schema.NonEmptyString,
  connectionId: Schema.NonEmptyString,
  cardId: Schema.NonEmptyString,
  placeId: Schema.NonEmptyString,
  level: Schema.Literals(LEVELS),
  op: Schema.NonEmptyString,
  endsAt: Schema.NullOr(Schema.Int),
});
export type ClientGrant = typeof ClientGrant.Type;

const REPLIES = {
  "client-grants": Schema.Struct({ paused: Schema.Boolean, grants: Schema.Array(ClientGrant) }),
  check: Schema.Struct({
    allowed: Schema.Boolean,
    visitor: Schema.NullOr(Visitor),
    reason: Schema.NullOr(Schema.String),
  }),
  link: Schema.Struct({ socket: Schema.String, path: Schema.String }),
  // Without a token the kitshn CLI could act as the machine, so an empty one is a failure.
  attest: Schema.Struct({
    token: Schema.NonEmptyString,
    exp: Schema.Number,
    externalId: Schema.String,
  }),
  "state-set": Schema.Unknown,
  "call-op": Schema.Unknown,
  expose: Schema.Unknown,
} as const;

/** The attested subjects of T3 agents join the kitshn Member set `<placeId>/t3:agents`. */
export const AGENTS_GROUP = "agents";

/** The requests that T3 sends, without their `id`. */
export type Request =
  | { readonly type: "client-grants"; readonly cardId: string }
  | {
      readonly type: "check";
      readonly cardId: string;
      readonly level: Level;
      readonly headers: Readonly<Record<string, string>>;
    }
  | { readonly type: "link"; readonly cardId: string }
  | {
      readonly type: "attest";
      readonly subject: string;
      readonly labels?: { readonly displayName: string; readonly displayNameAt?: string };
      /** The first call of a new subject puts it in the Member set `<placeId>/t3:<group>`. */
      readonly group?: typeof AGENTS_GROUP;
      readonly ttlMs?: number;
    }
  | {
      readonly type: "state-set";
      readonly blob: unknown;
      readonly expectedRev?: string | null;
      readonly scope: StateScope;
    }
  | {
      readonly type: "call-op";
      readonly op: string;
      /** Runs as the machine. Agents call ops through the `kitshn` CLI as their thread. */
      readonly input: unknown;
    }
  /** The whole list of tunnel exposures of this plugin. */
  | { readonly type: "expose"; readonly exposures: ReadonlyArray<TunnelExposure> };
export type ReplyOf<T extends Request["type"]> = (typeof REPLIES)[T]["Type"];

/** The answer of T3 to an `op` of the daemon. */
export type OpResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: string };

/**
 * Why a request to kitshn got no answer. `code`: the op error code of kitshn, such as
 * `not-found`.
 */
export class KitshnRequestError extends Schema.TaggedError<KitshnRequestError>()(
  "KitshnRequestError",
  {
    message: Schema.String,
    code: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

// The daemon answers local requests itself, but `register` and `state-set` can wait 10 seconds for
// kitshn. A `call-op` waits for kitshn too, whose machine ops take up to 10 minutes.
const REQUEST_TIMEOUT = Duration.seconds(30);
const CALL_OP_TIMEOUT = Duration.minutes(11);
const OPEN_TIMEOUT = Duration.seconds(5);
// Each `hold` starts a new one, so a daemon that keeps closing must not keep a caller waiting.
const CONFIRM_TIMEOUT = Duration.seconds(10);
const textEncoder = new TextEncoder();

/** Opens the plugin socket of the daemon. Tests put a daemon in memory here, on their own clock. */
export const PluginSocket = Context.Reference<
  (path: string) => Effect.Effect<Socket.Socket, never, Scope.Scope>
>("t3/fork/kitshn/PluginSocket", {
  defaultValue: () => (path) => NodeSocket.makeNet({ path, openTimeout: OPEN_TIMEOUT }),
});

/** The raw request of a session: its reply data, before the decode of its type. */
type SendRequest = (request: Request) => Effect.Effect<unknown, KitshnRequestError>;

/** How T3 answers the pushes that wait for an answer. */
export interface Answers {
  /** Answers an `op` of the daemon. */
  readonly answerOp: (id: string, result: OpResult) => Effect.Effect<void>;
  /** Refuses a `stream-open`: T3 declares no stream op. */
  readonly endStream: (stream: number, error: string) => Effect.Effect<void>;
}

export interface LiveConnection extends Answers {
  readonly registered: Registered;
  readonly request: SendRequest;
}

export interface Session extends LiveConnection {
  /** Completes with the reason when the socket closes. */
  readonly closed: Effect.Effect<string>;
}

export interface RegisterInput {
  readonly version: string;
  readonly ops: ReadonlyArray<{
    readonly name: string;
    readonly mode: "call";
    readonly level: Level;
    /** The text that an approver reads, with `{field}` of the input and `{card}`. */
    readonly ask?: { readonly text: string };
  }>;
}

const decodeRegistered = Schema.decodeUnknownEffect(Registered);

/**
 * One plugin socket connection, registered as `t3`. Every push goes to `onEvent` in order, also
 * the ones that come before `register` returns. The session ends with its scope; `closed`
 * completes when the daemon closes the socket.
 */
export const connectSession = Effect.fn("KitshnConnection.connectSession")(function* (
  path: string,
  register: RegisterInput,
  onEvent: (event: DaemonEvent, answers: Answers) => Effect.Effect<void>,
) {
  const socket = yield* (yield* PluginSocket)(path);
  // `makeNet` connects only when the reader opens, and a write before that waits for an open that
  // a failed connect never gives. Opening here fails at once with the socket error.
  const reader = yield* socket.reader;
  const writer = yield* socket.writer;
  const pending = new Map<string, Deferred.Deferred<unknown, KitshnRequestError>>();
  const closed = yield* Deferred.make<string>();
  let lastId = 0;

  // A write to a closed socket can wait without end, so the close ends the write.
  const write = (message: object) =>
    writer.write(`${JSON.stringify(message)}\n`).pipe(
      Effect.catch((error) =>
        Deferred.succeed(closed, `the kitshn socket refused a write: ${error.message}`),
      ),
      Effect.raceFirst(Deferred.await(closed)),
      Effect.asVoid,
    );

  const send = Effect.fn("KitshnConnection.send")(function* (
    message: object,
    timeout: Duration.Duration,
  ) {
    const id = `t${++lastId}`;
    const reply = yield* Deferred.make<unknown, KitshnRequestError>();
    pending.set(id, reply);
    const answered = yield* Effect.raceFirst(
      write({ ...message, id }).pipe(Effect.andThen(Deferred.await(reply))),
      Deferred.await(closed).pipe(
        Effect.flatMap((reason) => new KitshnRequestError({ message: reason })),
      ),
    ).pipe(Effect.timeoutOption(timeout), Effect.ensuring(Effect.sync(() => pending.delete(id))));
    if (Option.isNone(answered)) {
      return yield* new KitshnRequestError({ message: "kitshn did not answer in time." });
    }
    return answered.value;
  });

  const answers: Answers = {
    answerOp: (id, result) => write({ type: "result", id, ...result }),
    endStream: (stream, error) => write({ type: "stream-end", stream, error }),
  };

  // Untraced: one span per line would be noise.
  const handleLine = Effect.fnUntraced(function* (line: string) {
    if (line.trim() === "") return;
    const decoded = decodeDaemonLine(line);
    if (Option.isNone(decoded)) {
      // A line can hold a token, so only its length is logged.
      return yield* Effect.logWarning(
        `kitshn: skipped a daemon line that T3 does not know (${line.length} characters)`,
      );
    }
    const message = decoded.value;
    if (message.type !== "reply") return yield* onEvent(message, answers);
    const reply = pending.get(message.id);
    if (reply === undefined) return;
    yield* message.ok
      ? Deferred.succeed(reply, message.data)
      : Deferred.fail(
          reply,
          new KitshnRequestError({
            message: message.error,
            ...(message.code === undefined ? {} : { code: message.code }),
          }),
        );
  });

  yield* Stream.fromEffectRepeat(reader.pull).pipe(
    Stream.flattenIterable,
    Stream.map((chunk) => (typeof chunk === "string" ? textEncoder.encode(chunk) : chunk)),
    Stream.decodeText,
    Stream.splitLines,
    Stream.runForEach(handleLine),
    // A socket reports every close as an error; the close of the daemon is the normal end.
    Effect.catchIf(
      (error) => error.reason._tag === "SocketCloseError",
      () => Effect.void,
    ),
    Effect.matchCause({
      onSuccess: () => "kitshn closed the plugin socket",
      onFailure: (cause) =>
        `the kitshn plugin socket failed: ${Cause.pretty(cause).split("\n")[0]}`,
    }),
    Effect.flatMap((reason) => Deferred.succeed(closed, reason)),
    Effect.forkScoped,
  );
  // T3 can end the session too. A request that waits then ends at once, as after a close.
  yield* Effect.addFinalizer(() => Deferred.succeed(closed, "T3 closed the plugin socket"));

  const request: SendRequest = (input) =>
    send(input, input.type === "call-op" ? CALL_OP_TIMEOUT : REQUEST_TIMEOUT);
  const registered = yield* send(
    { type: "register", plugin: PLUGIN_NAME, version: register.version, ops: register.ops },
    REQUEST_TIMEOUT,
  ).pipe(
    Effect.flatMap((data) =>
      decodeRegistered(data).pipe(
        Effect.mapError(
          (cause) =>
            new KitshnRequestError({
              message: "kitshn answered register with an unknown shape.",
              cause,
            }),
        ),
      ),
    ),
  );
  return {
    ...answers,
    registered,
    request,
    closed: Deferred.await(closed),
  } satisfies Session;
});

/**
 * How a daemon of another OS user lets T3 connect (kitshn `docs/v3/architecture.md` §1.4): the
 * daemon gives its socket a group, and T3 runs as a member of that group.
 */
export const SOCKET_GROUP_HINT =
  "When the kitshn daemon runs as another OS user, set KITSHN_PLUGINS_SOCKET_GROUP on the daemon to a group of the T3 user, and set KITSHN_PLUGINS_SOCKET for both to the same path, in a folder outside the daemon's data folder, with mode 0750, that belongs to the daemon's user and to that group.";

const NOT_CONNECTED = `This server has no connection to kitshn. It needs kitshn 3 on this machine, joined to kitshn, with its daemon running. ${SOCKET_GROUP_HINT}`;

export class KitshnConnection extends Context.Service<
  KitshnConnection,
  {
    /**
     * The registered connection now, then each change; null while there is none. After a close it
     * stays for the `hold`: display and tool lists keep it, and a call waits for `settled` first.
     */
    readonly live: Stream.Stream<LiveConnection | null>;
    readonly current: Effect.Effect<LiveConnection | null>;
    /**
     * Ends at once, or during a `hold` when the next connection registers or the hold ends. A
     * decision about access reads the connection after it, so it never uses what a closed one said.
     */
    readonly settled: Effect.Effect<void>;
    /**
     * `settled`, and the new connection named its site and its accepted origins. False when that
     * takes 10 seconds: then no origin counts. `acceptedOrigins` alone is for display.
     */
    readonly confirmed: Effect.Effect<boolean>;
    /**
     * The peers of the last list from the daemon, also while it is away; none once kitshn is turned
     * off here. Set as each list arrives, so an older one never replaces a newer one.
     */
    readonly peers: () => ReadonlyArray<Peer>;
    /**
     * Counts `grants-changed` events and new connections at the moment they arrive, so an answer
     * to a request sent before the latest count is known to be old.
     */
    readonly grantsEpoch: Effect.Effect<number>;
    /** The daemon's pushes from now on, so a caller subscribes before it sends its request. */
    readonly subscribe: Effect.Effect<PubSub.Subscription<DaemonEvent>, never, Scope.Scope>;
    /** One request over the live connection, after `settled`, with its reply decoded. */
    readonly request: <R extends Request>(
      input: R,
    ) => Effect.Effect<ReplyOf<R["type"]>, KitshnRequestError>;
    /** The id of this server's T3 card, for `check`; null before kitshn made it. */
    readonly appCardId: Effect.Effect<string | null>;
    /**
     * The `https://` origin of the T3 site, which the app card's tunnel exposure serves, then each
     * change; null while the daemon has no exposure of T3.
     */
    readonly siteOrigin: Stream.Stream<string | null>;
    /** `KitshnProvider` only: the connection that registered, or null to drop all of the last one. */
    readonly attach: (live: LiveConnection | null) => Effect.Effect<void>;
    /** `KitshnProvider` only: the connection closed, and a restarted daemon can be back soon. */
    readonly hold: Effect.Effect<void>;
    /** `KitshnProvider` only: drops what the closed connection said and no later one said again. */
    readonly endHold: Effect.Effect<void>;
    /** `KitshnProvider` only. */
    readonly setAppCardId: (cardId: string | null) => Effect.Effect<void>;
    /** Use Kitshn approval even while a configured tunnel is reconnecting. */
    readonly ownsOrigin: (origin: string) => Effect.Effect<boolean>;
    readonly acceptedOrigins: Effect.Effect<ReadonlyArray<string>>;
    readonly mcpOrigin: Effect.Effect<string | null>;
    readonly setSiteOrigin: (origin: string | null, mcp?: string) => Effect.Effect<void>;
    readonly publish: (event: DaemonEvent) => Effect.Effect<void>;
  }
>()("t3/fork/kitshn/KitshnConnection") {}

export const make = Effect.gen(function* () {
  const live = yield* SubscriptionRef.make<LiveConnection | null>(null);
  const holding = yield* SubscriptionRef.make(false);
  const events = yield* PubSub.unbounded<DaemonEvent>();
  let grantsEpoch = 0;
  let appCardId: string | null = null;
  let accepted: typeof Accepted.Type = [];
  let peers: ReadonlyArray<Peer> = [];
  let mcpOrigin: string | null = null;
  let requestedOrigins: readonly string[] = [];
  const siteOrigin = yield* SubscriptionRef.make<string | null>(null);
  // What only the closed connection said. A new one names both again some calls after `register`.
  const old = yield* SubscriptionRef.make({ site: false, accepted: false });
  const dropOrigins = (which: { readonly site: boolean; readonly accepted: boolean }) =>
    Effect.suspend(() => {
      if (which.accepted) accepted = [];
      if (!which.site) return Effect.void;
      mcpOrigin = null;
      return SubscriptionRef.set(siteOrigin, null);
    });
  const confirmed = SubscriptionRef.changes(old).pipe(
    Stream.filter(({ site, accepted }) => !site && !accepted),
    Stream.runHead,
    Effect.timeoutOption(CONFIRM_TIMEOUT),
    Effect.map(Option.isSome),
  );
  const settled = SubscriptionRef.changes(holding).pipe(
    Stream.filter((held) => !held),
    Stream.runHead,
    Effect.asVoid,
  );
  const setLive = Effect.fn("KitshnConnection.setLive")(function* (next: LiveConnection | null) {
    grantsEpoch++;
    if (next === null) yield* dropOrigins({ site: true, accepted: true });
    yield* SubscriptionRef.set(live, next);
    yield* SubscriptionRef.set(holding, false);
    if (next === null) yield* SubscriptionRef.set(old, { site: false, accepted: false });
  });

  const request = Effect.fn("KitshnConnection.request")(function* <R extends Request>(input: R) {
    yield* settled;
    const connection = yield* SubscriptionRef.get(live);
    if (connection === null) return yield* new KitshnRequestError({ message: NOT_CONNECTED });
    const data = yield* connection.request(input);
    const schema: Schema.Decoder<ReplyOf<R["type"]>> = REPLIES[input.type];
    return yield* Schema.decodeUnknownEffect(schema)(data).pipe(
      Effect.mapError(
        (cause) =>
          new KitshnRequestError({
            message: `kitshn answered ${input.type} with an unknown shape.`,
            cause,
          }),
      ),
    );
  });

  return KitshnConnection.of({
    live: SubscriptionRef.changes(live),
    current: SubscriptionRef.get(live),
    settled,
    confirmed,
    grantsEpoch: Effect.sync(() => grantsEpoch),
    subscribe: PubSub.subscribe(events),
    request,
    appCardId: Effect.sync(() => appCardId),
    siteOrigin: SubscriptionRef.changes(siteOrigin),
    mcpOrigin: Effect.sync(() => mcpOrigin),
    ownsOrigin: Effect.fn("KitshnConnection.ownsOrigin")((origin: string) =>
      Effect.sync(() => requestedOrigins.includes(origin)),
    ),
    acceptedOrigins: Effect.gen(function* () {
      const site = yield* SubscriptionRef.get(siteOrigin);
      return accepted
        .filter((item) => item.cardId === appCardId)
        .map((item) => "https://" + item.hostname)
        .filter((origin) => origin === site || origin === mcpOrigin);
    }),
    setSiteOrigin: Effect.fn("KitshnConnection.setSiteOrigin")(function* (
      origin: string | null,
      mcp?: string,
    ) {
      // A disconnect clears accepted origins. Keep the last routing decision until
      // the provider reports its new configuration, including explicit MCP removal.
      if (origin !== null) requestedOrigins = mcp ? [origin, mcp] : [origin];
      mcpOrigin = mcp ?? null;
      yield* SubscriptionRef.set(siteOrigin, origin);
      yield* SubscriptionRef.update(old, (last) => ({ ...last, site: false }));
    }),
    setAppCardId: Effect.fn("KitshnConnection.setAppCardId")((cardId: string | null) =>
      Effect.sync(() => {
        // A new card has no answers yet, so the cached ones are old.
        if (cardId !== appCardId) grantsEpoch++;
        appCardId = cardId;
      }),
    ),
    peers: () => peers,
    attach: Effect.fn("KitshnConnection.attach")(function* (next) {
      peers = next?.registered.peers ?? [];
      yield* setLive(next);
    }),
    hold: Effect.gen(function* () {
      grantsEpoch++;
      // A connection that never named them again must not pass them on to the next one.
      yield* dropOrigins(yield* SubscriptionRef.get(old));
      yield* SubscriptionRef.set(old, { site: true, accepted: true });
      yield* SubscriptionRef.set(holding, true);
    }).pipe(Effect.withSpan("KitshnConnection.hold")),
    endHold: Effect.gen(function* () {
      if (yield* SubscriptionRef.get(holding)) return yield* setLive(null);
      yield* dropOrigins(yield* SubscriptionRef.get(old));
      yield* SubscriptionRef.set(old, { site: false, accepted: false });
    }).pipe(Effect.withSpan("KitshnConnection.endHold")),
    publish: Effect.fnUntraced(function* (event) {
      // Untraced: one span per daemon event would be noise.
      if (event.type === "grants-changed") grantsEpoch++;
      if (event.type === "exposures-changed") {
        accepted = event.accepted;
        yield* SubscriptionRef.update(old, (last) => ({ ...last, accepted: false }));
      }
      if (event.type === "reach-changed") peers = event.peers;
      yield* PubSub.publish(events, event);
    }),
  });
});

export const layer = Layer.effect(KitshnConnection, make);
