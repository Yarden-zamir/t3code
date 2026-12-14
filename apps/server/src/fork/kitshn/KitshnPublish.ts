/**
 * Fork: agents publish workspace files and folders to kitshn 3 (K-1116, K-1123) and change the
 * address of a card (K-1120). Each step is a `kitshn op` that runs as the thread (kitshn
 * packages/edge/src/v3/plugins/files.ts).
 */
import { type ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Mime from "effect/http/Mime";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as KitshnCli from "./KitshnCli.ts";

/** New cards inherit the Wires of the Private room. */
const PRIVATE_ROOM_ID = "private";
/** kitshn's built-in Member for anyone, signed in or not: a `view` Wire makes a card public. */
const EVERYONE_MEMBER_ID = "everyone";
/**
 * Known limit: a folder publishes one `files.publish` call per file. Revisit when kitshn takes a
 * folder in one call.
 */
const MAX_FOLDER_FILES = 500;
const HTML_EXTENSIONS = new Set([".html", ".htm"]);
const OCTET_STREAM = "application/octet-stream";

const Hostname = TrimmedNonEmptyString.check(Schema.isMaxLength(253)).annotate({
  description: "A full hostname in the kitshn zone, such as notes.example.com.",
});

export const KitshnPublishInput = Schema.Struct({
  path: TrimmedNonEmptyString.annotate({
    description: 'A file or folder, relative to the workspace. "." is the whole workspace.',
  }),
  card: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "A card that an earlier publish made. Its bytes are replaced.",
  }),
  title: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "The card title on kitshn. New cards only. Default: the file or folder name.",
  }),
  hostname: Schema.optional(Hostname),
  public: Schema.optional(Schema.Boolean).annotate({
    description: "Also to everyone, without a login. New cards only.",
  }),
});
export type KitshnPublishInput = typeof KitshnPublishInput.Type;

export const KitshnAddressInput = Schema.Struct({
  card: TrimmedNonEmptyString,
  hostname: Hostname,
});
export type KitshnAddressInput = typeof KitshnAddressInput.Type;

const PublishedKind = Schema.Literals(["page", "file", "folder"]);
type PublishedKind = typeof PublishedKind.Type;

export const KitshnPublishResult = Schema.Struct({
  card: TrimmedNonEmptyString,
  kind: PublishedKind,
  /** The web address, or null when the card has no hostname. */
  address: Schema.NullOr(Schema.String),
  updated: Schema.Boolean,
  files: Schema.Int,
});
export const KitshnAddressResult = Schema.Struct({
  card: TrimmedNonEmptyString,
  address: Schema.String,
});
/** kitshn made an Ask. The step did not run, and no later step ran. */
export const KitshnWaitingResult = Schema.Struct({
  outcome: Schema.Literal("waiting"),
  askId: Schema.String,
  /** The card that the steps before the Ask made, if any. */
  card: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export const KitshnPublishAnswer = Schema.Union([KitshnPublishResult, KitshnWaitingResult]);
export const KitshnAddressAnswer = Schema.Union([KitshnAddressResult, KitshnWaitingResult]);

export class KitshnPublishError extends Schema.TaggedError<KitshnPublishError>()(
  "KitshnPublishError",
  {
    reason: Schema.Literals(["outside_workspace", "not_found", "refused", "too_large"]),
    message: Schema.String,
  },
) {}

const fail = (reason: KitshnPublishError["reason"], message: string) =>
  new KitshnPublishError({ reason, message });

const decodePublishedFile = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ address: Schema.optional(TrimmedNonEmptyString) })),
);
const CreatedCard = Schema.Struct({ cardId: TrimmedNonEmptyString });
const decodeCreatedCard = Schema.decodeEffect(Schema.fromJsonString(CreatedCard));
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

/** kitshn made an Ask for a step, so that step and the steps after it did not run. */
class KitshnAsked extends Schema.TaggedError<KitshnAsked>()("KitshnAsked", {
  askId: Schema.String,
}) {}

const addressOf = (hostname: string | null, file: string | null) =>
  hostname === null ? null : `https://${hostname}/${file ?? ""}`;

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
      .pipe(Effect.mapError((error) => fail("refused", error.message)));
    if (output.exitCode === KitshnCli.ASKED_EXIT_CODE) {
      return yield* new KitshnAsked({ askId: KitshnCli.askIdOf(output.stderr) ?? "unknown" });
    }
    if (output.exitCode !== 0) {
      return yield* fail(
        "refused",
        KitshnCli.lastLine(output.stderr) ?? `kitshn ${name} exited with ${output.exitCode}.`,
      );
    }
    return output.stdout;
  });

  /** Runs `kitshn op <name> <input> [--body <file>]` as the thread, and gives its stdout. */
  const op = Effect.fn("KitshnPublish.op")(function* (
    threadId: ThreadId,
    name: string,
    input: unknown,
    body?: string,
  ) {
    const json = yield* encodeJson(input).pipe(Effect.orDie);
    return yield* run(threadId, name, [
      "op",
      name,
      json,
      ...(body === undefined ? [] : ["--body", body]),
    ]);
  });

  /**
   * `card.set_capability` replaces the whole workload config and kitshn refuses another driver, so
   * the new hostname goes into the config that the card holds now.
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
      Effect.mapError(() =>
        fail("not_found", `The card ${cardId} is no file or site card that this thread reaches.`),
      ),
    );
    yield* op(threadId, "card.set_capability", {
      cardId,
      capability: "workload",
      config: { ...config, hostname },
    });
  });

  const waiting = (tool: string, askId: string, card: string | null) => ({
    outcome: "waiting" as const,
    askId,
    card,
    message: `kitshn waits for the owner to approve Ask ${askId}, so this step did not run. Tell the user. After the approval, call ${tool} again${card === null ? " with the same arguments" : ` with card "${card}"`}.`,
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

  /** The files of a folder as site paths with `/`, after links resolve, without dot paths. */
  const folderFiles = Effect.fn("KitshnPublish.folderFiles")(function* (folder: string) {
    const names = yield* fileSystem
      .readDirectory(folder, { recursive: true })
      .pipe(Effect.mapError(() => fail("not_found", `${folder} cannot be read.`)));
    const files: Array<{ readonly file: string; readonly sitePath: string }> = [];
    for (const name of names) {
      if (name.split(path.sep).some((segment) => segment.startsWith("."))) continue;
      const file = yield* inside(folder, name).pipe(Effect.option);
      if (Option.isNone(file)) continue;
      const info = yield* fileSystem.stat(file.value).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") continue;
      files.push({ file: file.value, sitePath: name.split(path.sep).join("/") });
    }
    if (files.length === 0) return yield* fail("not_found", `${folder} has no file to publish.`);
    if (files.length > MAX_FOLDER_FILES) {
      return yield* fail(
        "too_large",
        `${folder} has ${files.length} files; kitshn_publish sends at most ${MAX_FOLDER_FILES}. Publish a build folder.`,
      );
    }
    return files;
  });

  const contentType = (file: string) => Option.getOrElse(Mime.getType(file), () => OCTET_STREAM);

  const publish: KitshnPublish["Service"]["publish"] = Effect.fn("KitshnPublish.publish")(
    function* (threadId, input) {
      const root = yield* workspaceRoot(threadId);
      const realRoot = yield* fileSystem
        .realPath(root)
        .pipe(Effect.mapError(() => fail("not_found", `The workspace ${root} does not exist.`)));
      const target = yield* inside(realRoot, input.path);
      const info = yield* fileSystem
        .stat(target)
        .pipe(Effect.mapError(() => fail("not_found", `${input.path} does not exist.`)));
      const name = path.basename(target);
      // A page is a site with one index.html, so its address is the bare hostname.
      const kind: PublishedKind =
        info.type === "Directory"
          ? "folder"
          : HTML_EXTENSIONS.has(path.extname(target).toLowerCase())
            ? "page"
            : "file";
      const uploads =
        kind === "folder"
          ? yield* folderFiles(target)
          : [{ file: target, sitePath: kind === "page" ? "index.html" : null }];

      let cardId: string | null = input.card ?? null;
      return yield* Effect.gen(function* () {
        if (cardId === null) {
          const created = yield* op(threadId, "card.create", {
            name: input.title ?? name,
            roomId: PRIVATE_ROOM_ID,
            placeId: null,
            capabilities: {
              workload: {
                driver: "site",
                hostname: input.hostname ?? null,
                ...(kind === "file" ? { file: name } : {}),
              },
            },
          });
          cardId = (yield* decodeCreatedCard(created).pipe(
            Effect.mapError(() =>
              fail("refused", "kitshn answered card.create without a card id."),
            ),
          )).cardId;
        } else if (input.hostname !== undefined) {
          yield* setHostname(threadId, cardId, input.hostname);
        }
        let address = addressOf(input.hostname ?? null, kind === "file" ? name : null);
        for (const upload of uploads) {
          const published = yield* op(
            threadId,
            "files.publish",
            { cardId, path: upload.sitePath, contentType: contentType(upload.file) },
            upload.file,
          );
          if (kind === "file") {
            const file = yield* decodePublishedFile(published).pipe(
              Effect.mapError(() => fail("refused", "Unexpected files.publish response.")),
            );
            address = file.address ?? address;
          }
        }
        if (input.public === true) {
          yield* op(threadId, "wire.set", {
            wireId: null,
            targetKind: "card",
            targetId: cardId,
            who: EVERYONE_MEMBER_ID,
            level: "view",
            ops: null,
            needsPasskey: false,
            asks: null,
            endsAt: null,
          });
        }
        return {
          card: cardId,
          kind,
          address,
          updated: input.card !== undefined,
          files: uploads.length,
        };
      }).pipe(
        Effect.catchTags({
          KitshnAsked: (asked) => Effect.succeed(waiting("kitshn_publish", asked.askId, cardId)),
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
          KitshnAsked: (asked) =>
            Effect.succeed(waiting("kitshn_address", asked.askId, input.card)),
        }),
      );
    },
  );

  return KitshnPublish.of({ publish, address });
});

export const layer = Layer.effect(KitshnPublish, make);
