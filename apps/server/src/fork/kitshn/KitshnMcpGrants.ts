import { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";

import type * as KitshnConnection from "./KitshnConnection.ts";

const descriptions = {
  "read-only": ["view", "Read only", "Read projects and threads."],
  "approval-required": [
    "use",
    "Ask for approval",
    "Start and message threads that ask before changes.",
  ],
  "auto-accept-edits": ["use", "Accept edits", "Allow file edits without a separate prompt."],
  auto: ["use", "Auto", "Let the agent decide when to ask for approval."],
  "full-access": [
    "control",
    "Full access",
    "Start and message full-access threads. Agents can run commands and edit files without prompts.",
  ],
} as const;

export const modes = AuthMcpClientAccess.literals.map((access) => {
  const [level, label, description] = descriptions[access];
  return { access, op: "t3.mcp." + access.replaceAll("-", "_"), level, label, description };
});
export const modeChoices = (ceiling: RuntimeMode | undefined) =>
  modes
    .filter(({ access }) => ceiling === undefined || cap(access, ceiling) === access)
    .map(({ access: _, ...choice }) => choice);
export const cap = (a: AuthMcpClientAccess, b: AuthMcpClientAccess) =>
  AuthMcpClientAccess.literals.indexOf(a) < AuthMcpClientAccess.literals.indexOf(b) ? a : b;

export const Identity = Schema.Struct({
  entryPlaceId: Schema.NonEmptyString,
  connectionId: Schema.NonEmptyString,
  memberId: Schema.NonEmptyString,
  op: Schema.NonEmptyString,
});
type Identity = typeof Identity.Type;
export const Forwarded = Schema.Struct({
  ...Identity.fields,
  cardId: Schema.NonEmptyString,
  placeId: Schema.NonEmptyString,
});
export type Forwarded = typeof Forwarded.Type;
export const FORWARD_PREFIX = "t3-delegation.";
export const encodeForwarded = Schema.encodeSync(Schema.fromJsonString(Forwarded));
export const decodeForwarded = Schema.decodeUnknownOption(Schema.fromJsonString(Forwarded));

export interface Delegation {
  readonly identity: Identity;
  readonly local: boolean;
  readonly access: AuthMcpClientAccess;
  readonly targets: ReadonlyArray<KitshnConnection.ClientGrant>;
  readonly current: Effect.Effect<boolean>;
  readonly awaitLoss: Effect.Effect<void>;
}

type Connection = KitshnConnection.KitshnConnection["Service"];
/** Its callers waited for `settled` or `confirmed`, so one call never waits twice. */
export const snapshot = Effect.fn("KitshnMcp.snapshot")(function* (kitshn: Connection) {
  const epoch = yield* kitshn.grantsEpoch;
  const cardId = yield* kitshn.appCardId;
  const placeId = (yield* kitshn.current)?.registered.machineId;
  if (!cardId || !placeId) return;
  const result = yield* kitshn
    .request({ type: "client-grants", cardId })
    .pipe(Effect.timeout("3 seconds"), Effect.option);
  if (Option.isNone(result) || epoch !== (yield* kitshn.grantsEpoch)) return;
  return { cardId, placeId, ...result.value };
});

// The socket answers from the daemon's lease. Never reuse a snapshot for another request.
export const delegation = Effect.fn("KitshnMcp.delegation")(function* (
  kitshn: Connection,
  identity: Identity,
  binding:
    | {
        readonly cardId: string;
        readonly valid: Effect.Effect<boolean>;
        readonly endsAt: number;
        readonly cardIds: ReadonlyArray<string>;
      }
    | {
        readonly destination: Forwarded;
        readonly machineId: string;
        readonly assertion: string;
        readonly access: AuthMcpClientAccess;
      },
) {
  const mode = modes.find((m) => m.op === identity.op);
  if (!mode) return;
  const read = Effect.gen(function* () {
    // A new connection moves the epoch, so each wait comes first. `valid` reads the origins.
    if ("destination" in binding) yield* kitshn.settled;
    else if (!(yield* kitshn.confirmed)) return;
    const epoch = yield* kitshn.grantsEpoch;
    const table = yield* snapshot(kitshn);
    if (!table) return;
    const { placeId, cardId, paused } = table;
    const now = yield* Clock.currentTimeMillis;
    const remote = "destination" in binding;
    if (remote) {
      if (
        paused ||
        binding.machineId !== identity.entryPlaceId ||
        binding.destination.placeId !== placeId ||
        binding.destination.cardId !== cardId ||
        placeId === identity.entryPlaceId
      )
        return;
      // Machine sessions can live longer than a link. Ask for the level this call still needs.
      const needed = cap(mode.access, binding.access);
      const check = yield* kitshn
        .request({
          type: "check",
          cardId,
          level: descriptions[needed][0],
          headers: { "cf-access-jwt-assertion": binding.assertion },
        })
        .pipe(Effect.timeout("3 seconds"), Effect.option);
      if (
        Option.isNone(check) ||
        !check.value.allowed ||
        check.value.visitor?.verifier !== "place" ||
        check.value.visitor.externalId !== identity.entryPlaceId
      )
        return;
    } else if (
      binding.cardId !== cardId ||
      placeId !== identity.entryPlaceId ||
      now >= binding.endsAt ||
      !(yield* binding.valid)
    )
      return;
    if (epoch !== (yield* kitshn.grantsEpoch)) return;
    const grants = table.grants.filter(
      (g) =>
        g.connectionId === identity.connectionId &&
        g.entryPlaceId === identity.entryPlaceId &&
        g.memberId === identity.memberId &&
        g.op === mode.op &&
        g.level === mode.level &&
        (g.endsAt === null || g.endsAt > now) &&
        (remote || binding.cardIds.includes(g.cardId)),
    );
    const local = grants.some((g) => g.cardId === cardId && g.placeId === placeId);
    const targets =
      paused || remote ? [] : grants.filter((g) => g.placeId !== placeId && g.cardId !== cardId);
    if (!local && targets.length === 0) return;
    const access = paused ? "read-only" : remote ? cap(mode.access, binding.access) : mode.access;
    return { local, targets, access, paused };
  });
  const initial = yield* read;
  if (!initial) return;
  const current = read.pipe(
    Effect.map(
      (latest) =>
        latest !== undefined &&
        latest.access === initial.access &&
        latest.paused === initial.paused &&
        (!initial.local || latest.local) &&
        initial.targets.every((target) =>
          latest.targets.some((g) => g.placeId === target.placeId && g.cardId === target.cardId),
        ),
    ),
  );
  const awaitLoss = Effect.scoped(
    Effect.gen(function* () {
      const events = yield* kitshn.subscribe;
      while (yield* current) {
        // The lease and bearer can also end without a push.
        yield* PubSub.take(events).pipe(Effect.timeoutOption("5 seconds"));
      }
    }),
  );
  return { identity, ...initial, current, awaitLoss } satisfies Delegation;
});
