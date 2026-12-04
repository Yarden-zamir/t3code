/**
 * Fork: `t3 native-push set-key` stores the FCM service account that native push sends with, and
 * `t3 native-push clear-key` removes it. The secret store is a folder of files, so these commands
 * work whether or not the server runs, and the server reads the key at its next push.
 */
import { decodeFcmServiceAccount } from "@t3tools/shared/fcmPush";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import {
  authLocationFlags,
  type CliAuthLocationFlags,
  resolveCliAuthConfig,
} from "../../cli/config.ts";
import { SERVICE_ACCOUNT_SECRET_NAME } from "./NativePush.ts";

const withSecrets = Effect.fn("nativePush.cli.withSecrets")(function* <A, E>(
  flags: CliAuthLocationFlags,
  run: (secrets: ServerSecretStore.ServerSecretStore["Service"]) => Effect.Effect<A, E>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, { quietLogs: true });
  return yield* ServerSecretStore.ServerSecretStore.pipe(
    Effect.flatMap(run),
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
      ),
    ),
  );
});

const setKeyCommand = Command.make("set-key", { ...authLocationFlags }).pipe(
  Command.withDescription(
    "Store the FCM service account JSON of the Firebase project of the fork Android APK. Reads the JSON from stdin.",
  ),
  Command.withExamples([
    {
      command: "t3 native-push set-key < service-account.json",
      description: "Store the key from a file.",
    },
  ]),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const text = yield* Stdio.Stdio.pipe(
        Effect.flatMap((stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)),
      );
      const account = yield* Effect.try({
        try: () => decodeFcmServiceAccount(text.trim()),
        catch: (cause) =>
          new CliError.UserError({
            cause,
            userMessage:
              "stdin must be a service account JSON with type service_account, project_id, client_email and private_key.",
          }),
      });
      yield* withSecrets(flags, (secrets) =>
        secrets.set(SERVICE_ACCOUNT_SECRET_NAME, new TextEncoder().encode(text.trim())),
      );
      yield* Console.log(
        `Stored the FCM service account ${account.client_email} of project ${account.project_id}.`,
      );
    }),
  ),
);

const clearKeyCommand = Command.make("clear-key", { ...authLocationFlags }).pipe(
  Command.withDescription("Remove the FCM service account. Native push then sends nothing."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      yield* withSecrets(flags, (secrets) => secrets.remove(SERVICE_ACCOUNT_SECRET_NAME));
      yield* Console.log("Removed the FCM service account.");
    }),
  ),
);

export const nativePushCommand = Command.make("native-push").pipe(
  Command.withDescription(
    "Native push to the fork Android APK through FCM. The server sends it when an FCM service account is stored.",
  ),
  Command.withSubcommands([setKeyCommand, clearKeyCommand]),
);
