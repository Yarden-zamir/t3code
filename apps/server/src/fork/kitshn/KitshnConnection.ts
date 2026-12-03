/**
 * Fork: the kitshn v3 plugin socket (`plugins.sock`, kitshn `packages/daemon/src/v3/protocol.ts`).
 * `connectSession` speaks the newline-delimited JSON of one connection. `KitshnConnection` shares
 * the live session: `KitshnProvider` owns it, and `KitshnGrants`, `MachinePeers` and `KitshnCli`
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
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

/** The plugin protocol that T3 speaks. The `register` answer names the daemon's. */
export const KITSHN_PROTOCOL = "3.0.0";
/** T3 is the plugin `t3` (kitshn allowlist); its card kinds are `t3` and `t3-<name>`. */
const PLUGIN_NAME = "t3";

export const LEVELS = ["view", "use", "control"] as const;
export type Level = (typeof LEVELS)[number];

/** Path A: a card on another machine that this machine reaches, and the address of its exposure. */
export const Peer = Schema.Struct({
  cardId: Schema.String,
  /** The id of the other machine's `place` card. */
  machineId: Schema.String,
  address: Schema.String,
});
export type Peer = typeof Peer.Type;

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
  /** A `call-op` that made an Ask. */
  askId: Schema.optionalKey(Schema.String),
});

/** The messages from the daemon that are no reply: the pushes. */
export const DaemonEvent = Schema.Union([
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
  Schema.Struct({
    type: Schema.Literal("state"),
    blob: Schema.Unknown,
    rev: Schema.NullOr(Schema.String),
  }),
]);
export type DaemonEvent = typeof DaemonEvent.Type;

const decodeDaemonLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([ReplyOk, ReplyError, DaemonEvent])),
);

/** The answer to `register`. */
export const Registered = Schema.Struct({
  protocol: Schema.String,
  linkSocket: Schema.String,
  peers: Schema.Array(Peer),
});
export type Registered = typeof Registered.Type;

const Visitor = Schema.Struct({
  verifier: Schema.Literals(["person", "token", "place"]),
  externalId: Schema.String,
  passkey: Schema.Boolean,
});
export type Visitor = typeof Visitor.Type;

/** The answers of the requests that wait for a reply, by request type. */
const REPLIES = {
  check: Schema.Struct({
    allowed: Schema.Boolean,
    visitor: Schema.NullOr(Visitor),
    reason: Schema.NullOr(Schema.String),
  }),
  link: Schema.Struct({ socket: Schema.String, path: Schema.String }),
  attest: Schema.Struct({ token: Schema.String, exp: Schema.Number, externalId: Schema.String }),
  "state-set": Schema.Unknown,
  "call-op": Schema.Unknown,
  /** `machineId` is the id of this machine's `place` card. */
  status: Schema.Struct({ connected: Schema.Boolean, machineId: Schema.String }),
} as const;

/** The requests that T3 sends, without their `id`. */
export type Request =
  | { readonly type: "status" }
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
      readonly labels?: Readonly<Record<string, string>>;
      readonly ttlMs?: number;
    }
  | { readonly type: "state-set"; readonly blob: unknown; readonly expectedRev?: string | null }
  | {
      readonly type: "call-op";
      readonly op: string;
      readonly input: unknown;
      /** With a subject, the call runs as that attested subject alone; without, as the machine. */
      readonly subject?: string;
      readonly labels?: Readonly<Record<string, string>>;
      readonly reason?: string;
    };
export type ReplyOf<T extends Request["type"]> = (typeof REPLIES)[T]["Type"];

/** The answer of T3 to an `op` of the daemon. */
export type OpResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: string };

/** Why a request to kitshn got no answer. `askId`: the call waits for an approver. */
export class KitshnRequestError extends Schema.TaggedError<KitshnRequestError>()(
  "KitshnRequestError",
  { message: Schema.String, askId: Schema.optional(Schema.String) },
) {}

// The daemon answers local requests itself; a `call-op` waits for kitshn, whose machine ops take
// up to 10 minutes.
const REQUEST_TIMEOUT = Duration.seconds(30);
const CALL_OP_TIMEOUT = Duration.minutes(11);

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
  /** The id of this machine's `place` card. */
  readonly machineId: string;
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
  }>;
}

const decodeRegistered = Schema.decodeUnknownEffect(Registered);
const decodeStatus = Schema.decodeUnknownEffect(REPLIES.status);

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
  const socket = yield* NodeSocket.makeNet({ path, openTimeout: Duration.seconds(5) });
  const writer = yield* socket.writer;
  const pending = new Map<string, Deferred.Deferred<unknown, KitshnRequestError>>();
  const closed = yield* Deferred.make<string>();
  let lastId = 0;

  const write = (message: object) =>
    writer.write(`${JSON.stringify(message)}\n`).pipe(
      Effect.catch((error) =>
        Deferred.succeed(closed, `the kitshn socket refused a write: ${error.message}`),
      ),
      Effect.asVoid,
    );

  const send = Effect.fn("KitshnConnection.send")(function* (
    message: object,
    timeout: Duration.Duration,
  ) {
    const id = `t${++lastId}`;
    const reply = yield* Deferred.make<unknown, KitshnRequestError>();
    pending.set(id, reply);
    yield* write({ ...message, id });
    const answered = yield* Effect.raceFirst(
      Deferred.await(reply),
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
            ...(message.askId === undefined ? {} : { askId: message.askId }),
          }),
        );
  });

  yield* Socket.toStream(socket).pipe(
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

  const request: SendRequest = (input) =>
    send(input, input.type === "call-op" ? CALL_OP_TIMEOUT : REQUEST_TIMEOUT);
  const registered = yield* send(
    { type: "register", plugin: PLUGIN_NAME, version: register.version, ops: register.ops },
    REQUEST_TIMEOUT,
  ).pipe(
    Effect.flatMap((data) =>
      decodeRegistered(data).pipe(
        Effect.mapError(
          () =>
            new KitshnRequestError({ message: "kitshn answered register with an unknown shape." }),
        ),
      ),
    ),
  );
  const status = yield* request({ type: "status" }).pipe(
    Effect.flatMap((data) =>
      decodeStatus(data).pipe(
        Effect.mapError(
          () =>
            new KitshnRequestError({ message: "kitshn answered status with an unknown shape." }),
        ),
      ),
    ),
  );
  return {
    ...answers,
    registered,
    machineId: status.machineId,
    request,
    closed: Deferred.await(closed),
  } satisfies Session;
});

const NOT_CONNECTED =
  "This server has no connection to kitshn. It needs kitshn 3 on this machine, joined to kitshn, with its daemon running.";

export class KitshnConnection extends Context.Service<
  KitshnConnection,
  {
    /** The registered connection now, then each change; null while none is open. */
    readonly live: Stream.Stream<LiveConnection | null>;
    readonly current: Effect.Effect<LiveConnection | null>;
    /**
     * Counts `grants-changed` events and new connections at the moment they arrive, so an answer
     * to a request sent before the latest count is known to be old.
     */
    readonly grantsEpoch: Effect.Effect<number>;
    /** The daemon's pushes from now on, so a caller subscribes before it sends its request. */
    readonly subscribe: Effect.Effect<PubSub.Subscription<DaemonEvent>, never, Scope.Scope>;
    /** One request over the live connection, with its reply decoded. */
    readonly request: <R extends Request>(
      input: R,
    ) => Effect.Effect<ReplyOf<R["type"]>, KitshnRequestError>;
    /** The id of this server's `t3-app` card, for `check`; null before kitshn made it. */
    readonly appCardId: Effect.Effect<string | null>;
    /** `KitshnProvider` only: the connection that registered, or null when it closed. */
    readonly attach: (live: LiveConnection | null) => Effect.Effect<void>;
    /** `KitshnProvider` only. */
    readonly setAppCardId: (cardId: string | null) => Effect.Effect<void>;
    readonly publish: (event: DaemonEvent) => Effect.Effect<void>;
  }
>()("t3/fork/kitshn/KitshnConnection") {}

export const make = Effect.gen(function* () {
  const live = yield* SubscriptionRef.make<LiveConnection | null>(null);
  const events = yield* PubSub.unbounded<DaemonEvent>();
  let grantsEpoch = 0;
  let appCardId: string | null = null;

  const request = Effect.fn("KitshnConnection.request")(function* <R extends Request>(input: R) {
    const connection = yield* SubscriptionRef.get(live);
    if (connection === null) return yield* new KitshnRequestError({ message: NOT_CONNECTED });
    const data = yield* connection.request(input);
    const schema: Schema.Decoder<ReplyOf<R["type"]>> = REPLIES[input.type];
    return yield* Schema.decodeUnknownEffect(schema)(data).pipe(
      Effect.mapError(
        () =>
          new KitshnRequestError({
            message: `kitshn answered ${input.type} with an unknown shape.`,
          }),
      ),
    );
  });

  return KitshnConnection.of({
    live: SubscriptionRef.changes(live),
    current: SubscriptionRef.get(live),
    grantsEpoch: Effect.sync(() => grantsEpoch),
    subscribe: PubSub.subscribe(events),
    request,
    appCardId: Effect.sync(() => appCardId),
    setAppCardId: Effect.fn("KitshnConnection.setAppCardId")((cardId: string | null) =>
      Effect.sync(() => {
        // A new card has no answers yet, so the cached ones are old.
        if (cardId !== appCardId) grantsEpoch++;
        appCardId = cardId;
      }),
    ),
    attach: Effect.fn("KitshnConnection.attach")(function* (next) {
      grantsEpoch++;
      yield* SubscriptionRef.set(live, next);
    }),
    publish: Effect.fnUntraced(function* (event) {
      // Untraced: one span per daemon event would be noise.
      if (event.type === "grants-changed") grantsEpoch++;
      yield* PubSub.publish(events, event);
    }),
  });
});

export const layer = Layer.effect(KitshnConnection, make);
