// oxlint-disable effecttsgo/node-builtin-import -- the subject is what stands on the disk: modes, links and empty folders.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type AccountError,
  InstanceRolloverGroupId,
} from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ProviderInstanceRegistryMutator from "../../provider/ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Accounts from "./Accounts.ts";
import { type FolderFs, shareAccountParts } from "./claudeAccountFolder.ts";

const claude = ProviderDriverKind.make("claudeAgent");
const codexDriver = ProviderDriverKind.make("codex");
const first = ProviderInstanceId.make("claudeAgent");
const work = ProviderInstanceId.make("work");
const codex = ProviderInstanceId.make("codex");
const provider = (instanceId: ProviderInstanceId, email?: string) =>
  ({
    instanceId,
    driver: instanceId === codex ? codexDriver : claude,
    auth: { status: "authenticated", ...(email === undefined ? {} : { email }) },
  }) as unknown as ServerProvider;

/** A home folder with a first account that has some of the shared parts, and one more account. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const home = NodePath.join(root, "home");
  const write = (path: string, text = path) =>
    Effect.promise(async () => {
      const file = NodePath.join(home, path);
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(file, text);
    });
  const read = (path: string) =>
    Effect.promise(() => NodeFSP.readFile(NodePath.join(home, path), "utf8"));
  const at = (path: string) => NodePath.join(home, path);
  yield* write(".claude/projects/app/session.jsonl");
  yield* write(".claude/settings.json", "{}");
  yield* write(".claude/skills/one/SKILL.md");
  yield* write(".claude/.credentials.json", "first login");
  yield* write(".claude/.claude.json", "{}");
  yield* write(".claude_work/.claude.json", "{}");
  // Answers like `claude auth status --json`, and only when the folder was used before.
  const binary = NodePath.join(root, "claude");
  yield* fs.writeFileString(
    binary,
    `#!/bin/sh\ntouch "$CLAUDE_CONFIG_DIR/asked"\necho '{"loggedIn":true,"email":"second@example.com"}'\n`,
  );
  yield* fs.chmod(binary, 0o755);
  const rebuilt: Array<ProviderInstanceId> = [];
  /** What a test bends: a read that is older than the stored settings. */
  const host: { readSettings?: ServerSettingsValue } = {};
  const layerSettings = Layer.effect(
    ServerSettings.ServerSettingsService,
    Effect.map(ServerSettings.ServerSettingsService, (service) => ({
      ...service,
      getSettings: Effect.suspend(() =>
        host.readSettings === undefined ? service.getSettings : Effect.succeed(host.readSettings),
      ),
    })),
  );
  const layerWith = <E, R>(
    stored: Layer.Layer<ServerSettings.ServerSettingsService, E, R>,
    policy = ManagedPolicy.layerTest(),
  ) =>
    Accounts.layer.pipe(
      Layer.provide(policy),
      Layer.provideMerge(layerSettings),
      Layer.provide(stored),
      Layer.provide(
        Layer.mergeAll(
          // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the service reads only the list; everything else here is real
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([
              provider(first, "first@example.com"),
              provider(work, "Second@example.com"),
              provider(codex),
            ]),
          }),
          Layer.succeed(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator, {
            reconcile: () => Effect.void,
            reloadSecrets: () => Effect.void,
            applySecret: () => Effect.succeed([]),
            rebuild: (ids) => Effect.sync(() => void rebuilt.push(...ids)),
          }),
          NodeCrypto.layerSecureRandom,
          Layer.succeed(HostProcess.HomeDirectory, home),
          Layer.succeed(HostProcess.Environment, { PATH: "/usr/bin:/bin" }),
        ),
      ),
    );
  const layer = layerWith(
    ServerSettings.layerTest({
      providerInstances: {
        [first]: {
          driver: claude,
          displayName: "First",
          environment: [
            { name: "DISABLE_TELEMETRY", value: "1", sensitive: false },
            { name: "ANTHROPIC_API_KEY", value: "a", sensitive: false },
            { name: "OTHER", value: "b", sensitive: true },
          ],
          config: { binaryPath: binary, launchArgs: "--chrome" },
        },
        [work]: { driver: claude, displayName: "Work", config: { homePath: "~/.claude_work" } },
        [codex]: { driver: codexDriver },
      },
    }),
  );
  /** Settings in a real file, with the sensitive values beside it, under `policy`. */
  const layerInFiles = (policy = ManagedPolicy.layerTest()) =>
    layerWith(
      ServerSettings.layer.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(policy),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerConfig.layerTest(root, NodePath.join(root, "t3"))),
        Layer.provide(NodeCrypto.layer),
        Layer.fresh,
      ),
      policy,
    );
  return { home, root, at, write, read, layer, layerInFiles, rebuilt, host };
});

const settingsNow = Effect.flatMap(
  ServerSettings.ServerSettingsService,
  ({ getSettings }) => getSettings,
);
const groupsNow = Effect.map(settingsNow, ({ instanceRollover }) =>
  instanceRollover.groups.map(({ name, instanceIds }) => ({ name, instanceIds })),
);
const reasonOf = <A, R>(effect: Effect.Effect<A, AccountError, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ reason }) => reason),
  );

it.layer(NodeServices.layer)("accounts", (it) => {
  it.effect("adds an account in a new private folder, linked before its instance exists", () =>
    Effect.gen(function* () {
      const { at, layer, rebuilt } = yield* setup;
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        const input = { with: first, name: "Second One" };
        const plan = yield* accounts.inspect(input);
        expect(plan).toMatchObject({
          folder: "~/.claude_second-one",
          exists: false,
          firstName: "First",
          signedIn: null,
        });
        expect(plan.parts).toEqual(
          ["projects", "settings.json", "skills"].map((part) => ({ part, state: "free" })),
        );
        yield* Effect.promise(() =>
          expect(NodeFSP.lstat(at(".claude_second-one"))).rejects.toThrow(),
        );

        const { instanceId } = yield* accounts.add(input);
        const folder = at(".claude_second-one");
        expect(NodeFS.statSync(folder).mode & 0o777).toBe(0o700);
        const links = NodeFS.readdirSync(folder)
          .toSorted()
          .map((name) => [name, NodeFS.readlinkSync(NodePath.join(folder, name))]);
        // No login, and nothing for the parts that the first account lacks.
        expect(links).toEqual([
          ["projects", "../.claude/projects"],
          ["settings.json", "../.claude/settings.json"],
          ["skills", "../.claude/skills"],
        ]);
        expect((yield* settingsNow).providerInstances[instanceId]).toEqual({
          driver: claude,
          displayName: "Second One",
          enabled: true,
          environment: [{ name: "DISABLE_TELEMETRY", value: "1", sensitive: false }],
          config: {
            binaryPath: expect.any(String),
            launchArgs: "--chrome",
            homePath: "~/.claude_second-one",
          },
        });
        expect(yield* groupsNow).toEqual([{ name: "Claude", instanceIds: [first, instanceId] }]);
        // The answer of the first call was lost, so the caller tries again.
        expect((yield* accounts.add(input)).instanceId).toBe(instanceId);
        expect(yield* groupsNow).toEqual([{ name: "Claude", instanceIds: [first, instanceId] }]);
        expect(rebuilt).toEqual([]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("takes over a folder with its sign-in, and loses none of its files", () =>
    Effect.gen(function* () {
      const { at, layer, write, read } = yield* setup;
      yield* write(".claude_second/.credentials.json", "second login");
      yield* write(".claude_second/settings.json", "own settings");
      yield* write(".claude_second/settings.json.before-t3", "older settings");
      yield* write(".claude_second/skills/mine/SKILL.md", "own skill");
      yield* Effect.promise(() => NodeFSP.mkdir(at(".claude_second/projects")));
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        const input = { with: first, name: "Second" };
        const plan = yield* accounts.inspect(input);
        expect(plan).toMatchObject({
          exists: true,
          signedIn: { email: "second@example.com" },
          sameAs: "Work",
          parts: [
            { part: "projects", state: "free" },
            { part: "settings.json", state: "own", keptAs: "settings.json.before-t3-2" },
            { part: "skills", state: "own", keptAs: "skills.before-t3" },
          ],
        });
        yield* accounts.add(input);
        expect(yield* read(".claude_second/projects/app/session.jsonl")).toContain("session");
        expect(yield* read(".claude_second/settings.json")).toBe("{}");
        expect(yield* read(".claude_second/settings.json.before-t3")).toBe("older settings");
        expect(yield* read(".claude_second/settings.json.before-t3-2")).toBe("own settings");
        expect(yield* read(".claude_second/skills.before-t3/mine/SKILL.md")).toBe("own skill");
        expect(yield* read(".claude_second/.credentials.json")).toBe("second login");
        expect(yield* read(".claude/.credentials.json")).toBe("first login");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("never touches own conversations or a link to another place", () =>
    Effect.gen(function* () {
      const { at, layer, write, read } = yield* setup;
      yield* write(".claude_second/projects/app/own.jsonl", "own conversation");
      yield* write("dotfiles/settings.json", "elsewhere");
      yield* Effect.promise(() =>
        NodeFSP.symlink("../dotfiles/settings.json", at(".claude_second/settings.json")),
      );
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        const { instanceId } = yield* accounts.add({ with: first, name: "Second" });
        expect(yield* read(".claude_second/projects/app/own.jsonl")).toBe("own conversation");
        expect(yield* read(".claude_second/settings.json")).toBe("elsewhere");
        const sharing = [
          {
            instanceId,
            firstName: "First",
            parts: [
              { part: "projects", state: "own-conversations" },
              { part: "settings.json", state: "elsewhere" },
              { part: "skills", state: "shared" },
            ],
          },
        ];
        expect(yield* accounts.sharing).toEqual(sharing);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("refuses every folder that is not a free one below the home folder", () =>
    Effect.gen(function* () {
      const { home, at, layer, write } = yield* setup;
      yield* write("a-file");
      yield* write("photos/one.jpg");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.join(home, "../outside/deep"), { recursive: true });
        await NodeFSP.symlink("../outside", at("leads-out"));
        await NodeFSP.symlink("nowhere", at("dangling"));
        await NodeFSP.symlink(".claude", at("alias"));
      });
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        for (const [folder, reason] of [
          ["/etc/claude", "outside-home"],
          [home, "outside-home"],
          ["~/", "outside-home"],
          ["relative", "outside-home"],
          ["~/../outside/new", "outside-home"],
          [`${home}/x/../../outside/new`, "outside-home"],
          ["~/leads-out", "outside-home"],
          ["~/leads-out/new", "outside-home"],
          ["~/leads-out/deep", "outside-home"],
          ["~/dangling", "outside-home"],
          ["~/a-file", "not-a-folder"],
          ["~/photos", "other-files"],
          ["~/missing/new", "parent-missing"],
          ["~/alias", "folder-in-use"],
          ["~/.claude_work", "folder-in-use"],
          ["~/.claude/new", "folder-inside-account"],
        ] as const) {
          const input = { with: first, name: "Second", folder };
          expect([folder, yield* reasonOf(accounts.inspect(input))]).toEqual([folder, reason]);
          expect([folder, yield* reasonOf(accounts.add(input))]).toEqual([folder, reason]);
        }
        expect(yield* reasonOf(accounts.add({ with: codex, name: "Second" }))).toBe("claude-only");
        const gone = ProviderInstanceId.make("gone");
        expect(yield* reasonOf(accounts.add({ with: gone, name: "Second" }))).toBe(
          "unknown-account",
        );
        // Nothing to share yet: the look and the call agree, and no folder is made.
        yield* Effect.promise(() => NodeFSP.rm(at(".claude"), { recursive: true }));
        const input = { with: first, name: "Second" };
        expect(yield* reasonOf(accounts.inspect(input))).toBe("first-unused");
        expect(yield* reasonOf(accounts.add(input))).toBe("first-unused");
        expect(NodeFS.existsSync(at(".claude_second"))).toBe(false);
        expect(yield* groupsNow).toEqual([]);
        const left = yield* Effect.promise(() =>
          NodeFSP.readdir(NodePath.join(home, "../outside")),
        );
        expect(left).toEqual(["deep"]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("changes no file when a policy refuses the new account", () =>
    Effect.gen(function* () {
      const { at, layerInFiles, write, read } = yield* setup;
      yield* write(".claude_second/.claude.json", "{}");
      yield* write(".claude_second/settings.json", "its own");
      const policy = ManagedPolicy.layerTest({
        schemaVersion: 1,
        organization: "Acme",
        limits: {
          providers: {
            instances: {
              [claude]: {
                locked: true,
                environment: [{ name: "CLAUDE_CONFIG_DIR", value: at(".claude") }],
              },
            },
          },
        },
      });
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        const refused = yield* accounts.add({ with: first, name: "Second" }).pipe(Effect.flip);
        expect(refused.message).toContain("Acme");
        expect(NodeFS.readdirSync(at(".claude_second"))).toEqual([".claude.json", "settings.json"]);
        expect(yield* read(".claude_second/settings.json")).toBe("its own");
        expect(yield* groupsNow).toEqual([]);
      }).pipe(Effect.provide(layerInFiles(policy)));
    }).pipe(Effect.scoped),
  );

  it.effect("completes after a crash at any step, with every file still there", () =>
    Effect.gen(function* () {
      let crashed = true;
      for (let crashAt = 1; crashed; crashAt++) {
        const { at, write, read } = yield* setup;
        yield* write(".claude_second/settings.json", "own settings");
        yield* write(".claude_second/skills/mine/SKILL.md", "own skill");
        yield* Effect.promise(() => NodeFSP.mkdir(at(".claude_second/projects")));
        let done = 0;
        const step =
          <Args extends ReadonlyArray<unknown>, A>(run: (...args: Args) => Promise<A>) =>
          async (...args: Args) => {
            if (++done === crashAt) throw new Error("crash");
            return run(...args);
          };
        const crashing = {
          ...NodeFSP,
          mkdir: step(NodeFSP.mkdir),
          open: step(NodeFSP.open),
          rename: step(NodeFSP.rename),
          rmdir: step(NodeFSP.rmdir),
          symlink: step(NodeFSP.symlink),
        } as FolderFs;
        const [from, to] = [at(".claude"), at(".claude_second")];
        crashed = yield* Effect.promise(async () => {
          const failed = await shareAccountParts(from, to, undefined, crashing).then(
            () => false,
            () => true,
          );
          await shareAccountParts(from, to);
          return failed;
        });
        // mkdir, rmdir, link, two reservations with a rename and a link each: the last run has no crash.
        expect(crashed).toBe(crashAt <= 9);
        expect(yield* read(".claude_second/projects/app/session.jsonl")).toContain("session");
        expect(yield* read(".claude_second/settings.json")).toBe("{}");
        const names = NodeFS.readdirSync(to).map(
          (name) => [name, NodePath.join(to, name)] as const,
        );
        const keptOf = (part: string) =>
          names.flatMap(([name, path]) => (name.startsWith(`${part}.before-t3`) ? [path] : []));
        const kept = {
          settings: keptOf("settings.json")
            .map((path) => NodeFS.readFileSync(path, "utf8"))
            .filter(Boolean),
          skills: keptOf("skills").flatMap((path) => NodeFS.readdirSync(path)),
        };
        expect([crashAt, kept]).toEqual([
          crashAt,
          { settings: ["own settings"], skills: ["mine"] },
        ]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("goes on with the folder that a crash before the save left", () =>
    Effect.gen(function* () {
      const { at, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(at(".claude_second"), { mode: 0o700 });
          await NodeFSP.symlink("../.claude/projects", at(".claude_second/projects"));
        });
        const plan = yield* accounts.inspect({ with: first, name: "Second" });
        expect(plan.parts.map(({ state }) => state)).toEqual(["shared", "free", "free"]);
        const { instanceId } = yield* accounts.add({ with: first, name: "Second" });
        expect(yield* groupsNow).toEqual([{ name: "Claude", instanceIds: [first, instanceId] }]);
        // Claude Code never ran here, so nothing asked it, which would have written into the folder.
        const names = yield* Effect.promise(() => NodeFSP.readdir(at(".claude_second")));
        expect(names).not.toContain("asked");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "finds the folder that a sensitive variable names, and keeps its value out of the file",
    () =>
      Effect.gen(function* () {
        const { at, root, layerInFiles, write, read } = yield* setup;
        yield* write("vault/projects/app/vault.jsonl", "vault conversation");
        yield* Effect.gen(function* () {
          const accounts = yield* Accounts.Accounts;
          const settings = yield* ServerSettings.ServerSettingsService;
          const variable = { name: "CLAUDE_CONFIG_DIR", value: at("vault"), sensitive: true };
          yield* settings.updateProviderInstance({
            operation: "upsert",
            instanceId: first,
            instance: { driver: claude, displayName: "First", environment: [variable] },
          });
          const input = { with: first, name: "Second" };
          const plan = yield* accounts.inspect(input);
          expect(plan.parts.map(({ part }) => part)).toEqual(["projects"]);
          const { instanceId } = yield* accounts.add(input);
          expect(yield* read(".claude_second/projects/app/vault.jsonl")).toBe("vault conversation");
          expect((yield* accounts.sharing)[0]).toMatchObject({
            instanceId,
            parts: plan.parts.map(({ part }) => ({ part, state: "shared" })),
          });
          const files = NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" });
          const stored = files.filter(
            (file) => NodePath.basename(file) === "settings.json" && file.startsWith("t3"),
          );
          expect(stored).toHaveLength(1);
          const text = NodeFS.readFileSync(NodePath.join(root, stored[0]!), "utf8");
          expect(text).toContain(instanceId);
          expect(text).not.toContain(at("vault"));

          // A folder that only a secret provider knows is never guessed.
          yield* settings.updateProviderInstance({
            operation: "upsert",
            instanceId: work,
            instance: {
              driver: claude,
              displayName: "Work",
              environment: [
                {
                  name: "CLAUDE_CONFIG_DIR",
                  value: {
                    provider: SecretProviderId.make("onepassword"),
                    reference: "op://vault/claude/folder",
                  },
                  sensitive: true,
                },
              ],
            },
          });
          const refused = yield* accounts.add({ with: work, name: "Third" }).pipe(Effect.flip);
          expect(refused.message).toContain('"Work"');
          expect(NodeFS.existsSync(at(".claude_third"))).toBe(false);
        }).pipe(Effect.provide(layerInFiles()));
      }).pipe(Effect.scoped),
  );

  it.effect("shares again with an account in use, and creates its instance again each time", () =>
    Effect.gen(function* () {
      const { at, layer, rebuilt, write, read } = yield* setup;
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        yield* accounts.edit({ type: "start", instanceId: first });
        const group = (yield* settingsNow).instanceRollover.groups[0]!.id;
        yield* accounts.edit({ type: "place", instanceId: work, group });
        // The first account has nothing to share with itself.
        yield* accounts.share(first);
        expect(rebuilt).toEqual([]);
        // Its folder can be gone.
        yield* Effect.promise(() => NodeFSP.rm(at(".claude_work"), { recursive: true }));
        yield* accounts.share(work);
        // The links are there, and nobody knows whether the instance came back: a secret can lock it.
        yield* accounts.share(work);
        expect(rebuilt).toEqual([work, work]);
        // Something replaced the link with a file.
        yield* Effect.promise(() => NodeFSP.rm(at(".claude_work/settings.json")));
        yield* write(".claude_work/settings.json", "changed there");
        expect((yield* accounts.sharing)[0]?.parts[1]).toEqual({
          part: "settings.json",
          state: "own",
          keptAs: "settings.json.before-t3",
        });
        yield* accounts.share(work);
        expect(yield* read(".claude_work/settings.json.before-t3")).toBe("changed there");
        expect(rebuilt).toEqual([work, work, work]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("links to the group of the moment, not to the one of an earlier read", () =>
    Effect.gen(function* () {
      const { at, layer, write, read, host } = yield* setup;
      yield* write(".claude_work/projects/app/work.jsonl", "work conversation");
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        yield* accounts.edit({ type: "start", instanceId: first });
        const { instanceId: third } = yield* accounts.add({ with: first, name: "New" });
        const before = yield* settingsNow;
        // The third account moves to the group of "Work" after a call read the settings.
        yield* accounts.edit({ type: "leave", instanceId: third });
        yield* accounts.edit({ type: "start", instanceId: work });
        const group = (yield* settingsNow).instanceRollover.groups.at(-1)!.id;
        yield* accounts.edit({ type: "place", instanceId: third, group });
        host.readSettings = before;
        yield* accounts.add({ with: third, name: "Fourth" });
        expect(yield* read(".claude_fourth/projects/app/work.jsonl")).toBe("work conversation");
        yield* Effect.promise(() => NodeFSP.rm(at(".claude_new"), { recursive: true }));
        yield* accounts.share(third);
        expect(yield* read(".claude_new/projects/app/work.jsonl")).toBe("work conversation");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("renames no account that is not there, and puts none into a group", () =>
    Effect.gen(function* () {
      const { layer } = yield* setup;
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateProviderInstance({ operation: "remove", instanceId: work });
        // The registry still lists it for a moment.
        const rename = { type: "rename", instanceId: work, name: "Office" } as const;
        expect(yield* reasonOf(accounts.edit(rename))).toBe("unknown-account");
        // Known names of a driver without an account of its own, and of one that is retired.
        for (const id of ["acpRegistry", "grok"]) {
          const instanceId = ProviderInstanceId.make(id);
          for (const edit of [
            { type: "rename", instanceId, name: "Office" },
            { type: "start", instanceId },
          ] as const)
            expect([id, yield* reasonOf(accounts.edit(edit))]).toEqual([id, "unknown-account"]);
        }
        expect(Object.keys((yield* settingsNow).providerInstances)).toEqual([first, codex]);
        // Built in, and without an entry until now.
        yield* settings.updateProviderInstance({ operation: "remove", instanceId: codex });
        yield* accounts.edit({ type: "rename", instanceId: codex, name: "Codex two" });
        expect((yield* settingsNow).providerInstances[codex]).toEqual({
          driver: codexDriver,
          displayName: "Codex two",
        });
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("creates an account again after any new link, also when a later step fails", () =>
    Effect.gen(function* () {
      const { at, layer, rebuilt, write } = yield* setup;
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        yield* accounts.edit({ type: "start", instanceId: first });
        const group = (yield* settingsNow).instanceRollover.groups[0]!.id;
        yield* accounts.edit({ type: "place", instanceId: work, group });
        // Nobody can read a link to itself, so the second part fails after the first is linked.
        yield* Effect.promise(async () => {
          await NodeFSP.rm(at(".claude/settings.json"));
          await NodeFSP.symlink("settings.json", at(".claude/settings.json"));
        });
        expect(yield* reasonOf(accounts.share(work))).toBe("failed");
        expect(NodeFS.readlinkSync(at(".claude_work/projects"))).toBe("../.claude/projects");
        expect(rebuilt).toEqual([work]);

        yield* Effect.promise(() => NodeFSP.rm(at(".claude/settings.json")));
        yield* write(".claude/settings.json", "{}");
        // "Add account" with the folder of a saved account completes it, and stops it only for a link.
        const again = { with: first, name: "Work", folder: "~/.claude_work" };
        yield* accounts.add(again);
        yield* accounts.add(again);
        expect(rebuilt).toEqual([work, work]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("keeps every change that happens at the same time", () =>
    Effect.gen(function* () {
      const { layer } = yield* setup;
      yield* Effect.gen(function* () {
        const accounts = yield* Accounts.Accounts;
        yield* accounts.edit({ type: "start", instanceId: first });
        const group = (yield* settingsNow).instanceRollover.groups[0]!.id;
        yield* Effect.all(
          [
            accounts.add({ with: first, name: "Second" }),
            accounts.edit({ type: "rename-group", group, name: "Home" }),
            accounts.add({ with: first, name: "Third" }),
            accounts.edit({ type: "place", instanceId: work, group, position: 0 }),
            accounts.edit({ type: "rename", instanceId: codex, name: "Codex two" }),
          ],
          { concurrency: "unbounded" },
        );
        const [saved] = yield* groupsNow;
        expect(saved?.name).toBe("Home");
        expect(saved?.instanceIds.toSorted()).toEqual(
          [first, "claudeAgent_second", "claudeAgent_third", work].toSorted(),
        );
        expect((yield* settingsNow).providerInstances[codex]?.displayName).toBe("Codex two");
        // Another provider never joins the group, and an unknown group changes nothing.
        expect(yield* reasonOf(accounts.edit({ type: "place", instanceId: codex, group }))).toBe(
          "unknown-account",
        );
        const gone = InstanceRolloverGroupId.make("gone");
        expect(
          yield* reasonOf(accounts.edit({ type: "place", instanceId: first, group: gone })),
        ).toBe("unknown-account");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );
});
