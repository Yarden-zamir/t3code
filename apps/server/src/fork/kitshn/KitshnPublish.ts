/**
 * Fork: agents publish a workspace file or folder with `kitshn publish` and change the address of a
 * card (K-1120). kitshn decides which page, which address, which files stay out and what an approver
 * reads. Each call runs as the thread, so kitshn remembers a page per thread and path.
 */
import { type ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as KitshnCli from "./KitshnCli.ts";

const Hostname = TrimmedNonEmptyString.check(Schema.isMaxLength(253)).annotate({
  description: "Full hostname in the kitshn zone, such as notes.example.com.",
});

export const KitshnPublishInput = Schema.Struct({
  path: TrimmedNonEmptyString.annotate({
    description: 'Workspace file or folder; "." is all of it.',
  }),
  card: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "Card or address of a page from another thread or path.",
  }),
  name: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "New page's name; sets its address.",
  }),
  room: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "Room of a new page. Default: Private, or your only Room unless public.",
  }),
  public: Schema.optional(Schema.Boolean).annotate({
    description:
      "New page in an already public Room. Never gives access. If none exists, tell the user.",
  }),
  new: Schema.optional(Schema.Boolean).annotate({
    description: "Second page from the same path.",
  }),
});
export type KitshnPublishInput = typeof KitshnPublishInput.Type;

export const KitshnAddressInput = Schema.Struct({
  card: TrimmedNonEmptyString,
  hostname: Hostname,
});
export type KitshnAddressInput = typeof KitshnAddressInput.Type;

const Viewers = Schema.Struct({ everyone: Schema.Boolean, people: Schema.Int });
export const KitshnPublishResult = Schema.Struct({
  card: TrimmedNonEmptyString,
  name: Schema.String,
  room: Schema.String,
  /** The web address, or null when the page has none. */
  address: Schema.NullOr(Schema.String),
  /** `starting`: kitshn still connects the address, which can take a minute. */
  state: Schema.Literals(["live", "starting"]),
  change: Schema.Literals(["new", "updated", "none"]),
  version: Schema.Int,
  /** Who can open the page now. */
  viewers: Viewers,
  /** Hidden files, links and dependencies that a page never takes. */
  leftOut: Schema.Array(Schema.String),
});
export const KitshnAddressResult = Schema.Struct({
  card: TrimmedNonEmptyString,
  address: Schema.String,
});
/** kitshn made an Ask, so nothing changed yet. */
export const KitshnWaitingResult = Schema.Struct({
  outcome: Schema.Literal("waiting"),
  askId: Schema.String,
  /** Where the owner answers. null: kitshn printed none. */
  askUrl: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export const KitshnPublishAnswer = Schema.Union([KitshnPublishResult, KitshnWaitingResult]);
export const KitshnAddressAnswer = Schema.Union([KitshnAddressResult, KitshnWaitingResult]);

export class KitshnPublishError extends Schema.TaggedError<KitshnPublishError>()(
  "KitshnPublishError",
  {
    reason: Schema.Literals(["outside_workspace", "not_found", "refused"]),
    message: Schema.String,
  },
) {}

const fail = (reason: KitshnPublishError["reason"], message: string) =>
  new KitshnPublishError({ reason, message });

/** What `kitshn publish --json` prints (kitshn packages/kitshn/src/v3/publish.ts). */
const Page = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  room: Schema.String,
});
const { card: _card, name: _name, room: _room, ...published } = KitshnPublishResult.fields;
const decodePublished = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ ...published, page: Page })),
);
const decodeWaiting = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      state: Schema.Literal("waiting"),
      askId: TrimmedNonEmptyString,
      askUrl: TrimmedNonEmptyString,
    }),
  ),
);
/** kitshn prints this when no later call finds the Ask (`ASK_RECOVERY_LIMIT` of kitshn packages/core/src/commands.ts). */
const LINK_ONCE = "This request ID cannot recover it.";
/** The cards of `kitshn state --json`, with the config of each capability. */
const StateCards = Schema.Struct({
  cards: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      capabilities: Schema.Record(Schema.String, Schema.Struct({ config: Schema.Unknown })),
    }),
  ),
});
const decodeStateCards = Schema.decodeEffect(Schema.fromJsonString(StateCards));
const WorkloadConfig = Schema.Record(Schema.String, Schema.Unknown);
const decodeWorkloadConfig = Schema.decodeUnknownEffect(WorkloadConfig);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const CALL_AGAIN = "Call the tool again with the same arguments: it goes on where it stopped.";
/** After a `new` page went live, the same call makes one more page. */
const LOOK_FIRST =
  'The page may exist already. Look for it with `kitshn ls` first: the same call with "new" can make another one.';

/** kitshn made an Ask for a step, so that step and the steps after it did not run. */
class KitshnAsked extends Schema.TaggedError<KitshnAsked>()("KitshnAsked", {
  askId: Schema.String,
  askUrl: Schema.NullOr(Schema.String),
  /** kitshn cannot show the link again. */
  linkOnce: Schema.Boolean,
}) {}

export class KitshnPublish extends Context.Service<
  KitshnPublish,
  {
    readonly publish: (
      threadId: ThreadId,
      input: KitshnPublishInput,
    ) => Effect.Effect<typeof KitshnPublishAnswer.Type, KitshnPublishError>;
    readonly address: (
      threadId: ThreadId,
      input: KitshnAddressInput,
    ) => Effect.Effect<typeof KitshnAddressAnswer.Type, KitshnPublishError>;
  }
>()("t3/fork/kitshn/KitshnPublish") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const cli = yield* KitshnCli.KitshnCli;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  /** Runs `kitshn <args>` as the thread, and gives its stdout. */
  const run = Effect.fn("KitshnPublish.run")(function* (
    threadId: ThreadId,
    name: string,
    args: ReadonlyArray<string>,
  ) {
    const output = yield* cli
      .run(args, threadId)
      .pipe(
        Effect.mapError((error) =>
          fail(
            "refused",
            error._tag === "KitshnCliError" && error.reason === "timed_out"
              ? `${error.message} ${args.includes("--new") ? LOOK_FIRST : CALL_AGAIN}`
              : error.message,
          ),
        ),
      );
    if (output.exitCode === KitshnCli.ASKED_EXIT_CODE) {
      // `kitshn publish --json` names the Ask on stdout, `kitshn op` only on stderr.
      const asked = Option.getOrElse(decodeWaiting(output.stdout), () =>
        KitshnCli.askOf(output.stderr),
      );
      return yield* new KitshnAsked({
        askId: asked?.askId ?? "unknown",
        askUrl: asked?.askUrl ?? null,
        linkOnce: output.stderr.includes(LINK_ONCE),
      });
    }
    if (output.exitCode !== 0) {
      const said = KitshnCli.refusalOf(output.stderr);
      return yield* fail(
        "refused",
        said?.startsWith("unknown command") === true
          ? `The kitshn on this machine has no ${name} command. Tell the user to update it.`
          : (said ?? `kitshn ${name} exited with ${output.exitCode}.`),
      );
    }
    return output.stdout;
  });

  /** Runs `kitshn op <name> <input>` as the thread, and gives its stdout. */
  const op = Effect.fn("KitshnPublish.op")(function* (
    threadId: ThreadId,
    name: string,
    input: unknown,
  ) {
    const json = yield* encodeJson(input).pipe(Effect.orDie);
    return yield* run(threadId, name, ["op", name, json]);
  });

  const noSite = (cardId: string) =>
    fail("not_found", `The card ${cardId} is no file or site card that this thread reaches.`);

  /**
   * `card.set_capability` replaces the whole workload config and kitshn refuses another driver, so
   * the new hostname goes into the config that the card holds now. A published page keeps its
   * addresses in `hostnames` and `address`, and one from kitshn 2 also in `v2.addresses`. Without
   * them, the old address stops answering.
   */
  const setHostname = Effect.fn("KitshnPublish.setHostname")(function* (
    threadId: ThreadId,
    cardId: string,
    hostname: string,
  ) {
    const stdout = yield* run(threadId, "state", ["state", "--json"]);
    const state = yield* decodeStateCards(stdout).pipe(
      Effect.mapError(() => fail("refused", "kitshn state answered with no card list.")),
    );
    const workload = state.cards.find((card) => card.id === cardId)?.capabilities["workload"];
    const config = yield* decodeWorkloadConfig(workload?.config).pipe(
      Effect.mapError(() => noSite(cardId)),
    );
    // Another workload, such as a Compose app, gets its addresses from its own deploy.
    if (config["driver"] !== "site") return yield* noSite(cardId);
    const { hostnames: _hostnames, address: _address, v2, ...rest } = config;
    const imported = yield* decodeWorkloadConfig(v2 ?? {}).pipe(Effect.orElseSucceed(() => ({})));
    const { addresses: _addresses, ...kept }: Record<string, unknown> = imported;
    yield* op(threadId, "card.set_capability", {
      cardId,
      capability: "workload",
      config: { ...rest, ...(v2 === undefined ? {} : { v2: kept }), hostname },
    });
  });

  const waiting = (tool: string, { askId, askUrl, linkOnce }: KitshnAsked) => ({
    outcome: "waiting" as const,
    askId,
    askUrl,
    message: `kitshn waits for the owner to approve Ask ${askId}, so nothing changed yet. ${askUrl === null ? "Tell the user." : "Give the user askUrl."}${linkOnce ? " Keep that link: kitshn cannot show it again." : ""} After the approval, call ${tool} again with the same arguments.`,
  });

  const workspaceRoot = Effect.fn("KitshnPublish.workspaceRoot")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt !== null) {
      return yield* fail("not_found", `Thread '${threadId}' has no workspace.`);
    }
    if (shell.worktreePath !== null) return shell.worktreePath;
    const project = yield* projects
      .getById(shell.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(project)) {
      return yield* fail("not_found", `Thread '${threadId}' has no workspace.`);
    }
    return project.value.workspaceRoot;
  });

  /** Publishing makes data public, so a real path must stay inside `root`, out of dot folders. */
  const inside = Effect.fn("KitshnPublish.inside")(function* (root: string, requested: string) {
    const target = yield* fileSystem
      .realPath(path.resolve(root, requested))
      .pipe(Effect.mapError(() => fail("not_found", `${requested} does not exist.`)));
    const relative = path.relative(root, target);
    const segments = relative === "" ? [] : relative.split(path.sep);
    if (path.isAbsolute(relative) || segments.some((segment) => segment.startsWith("."))) {
      return yield* fail(
        "outside_workspace",
        `${requested} is outside the workspace ${root} or under a dot folder. kitshn_publish sends only files and folders inside the workspace.`,
      );
    }
    return target;
  });

  const publish: KitshnPublish["Service"]["publish"] = Effect.fn("KitshnPublish.publish")(
    function* (threadId, input) {
      const root = yield* workspaceRoot(threadId);
      const realRoot = yield* fileSystem
        .realPath(root)
        .pipe(Effect.mapError(() => fail("not_found", `The workspace ${root} does not exist.`)));
      const target = yield* inside(realRoot, input.path);
      return yield* run(threadId, "publish", [
        "publish",
        target,
        "--json",
        ...(input.card === undefined ? [] : [`--to=${input.card}`]),
        ...(input.name === undefined ? [] : [`--name=${input.name}`]),
        ...(input.room === undefined ? [] : [`--room=${input.room}`]),
        ...(input.public === true ? ["--public"] : []),
        ...(input.new === true ? ["--new"] : []),
      ]).pipe(
        Effect.flatMap((stdout) =>
          decodePublished(stdout).pipe(
            Effect.mapError(() =>
              fail(
                "refused",
                "kitshn publish answered with no page. Update kitshn on this machine.",
              ),
            ),
          ),
        ),
        Effect.map(({ page, ...result }) => ({
          card: page.id,
          name: page.name,
          room: page.room,
          ...result,
        })),
        Effect.catchTags({
          KitshnAsked: (asked) => Effect.succeed(waiting("kitshn_publish", asked)),
        }),
      );
    },
  );

  // Known limit: kitshn 3 keeps no old hostname, so the old address stops answering at once.
  // Revisit when kitshn redirects an old hostname.
  const address: KitshnPublish["Service"]["address"] = Effect.fn("KitshnPublish.address")(
    function* (threadId, input) {
      return yield* setHostname(threadId, input.card, input.hostname).pipe(
        Effect.as({ card: input.card, address: `https://${input.hostname}/` }),
        Effect.catchTags({
          KitshnAsked: (asked) => Effect.succeed(waiting("kitshn_address", asked)),
        }),
      );
    },
  );

  return KitshnPublish.of({ publish, address });
});

export const layer = Layer.effect(KitshnPublish, make);
