import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { it as effectIt } from "@effect/vitest";
import { describe, expect, it } from "vite-plus/test";
import { resolveProjectScripts } from "./projectScripts.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import {
  applyServerSettingsPatch,
  persistedAllowsBackgroundNetwork,
  readPersistedServerSettings,
} from "./serverSettings.ts";

const FOLDED_SERVER_SETTINGS = { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true };

describe("serverSettings helpers", () => {
  it("adds and removes pinned messages per entry, so two clients keep each other's pins", () => {
    const pin = (messageId: string) => ({
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make(messageId),
      pinnedAt: "2026-10-25T00:00:00.000Z",
      excerpt: messageId,
      threadTitle: "Pins",
    });
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      pinnedMessages: { "thread-1#m1": pin("m1") },
    });
    const both = applyServerSettingsPatch(first, { pinnedMessages: { "thread-1#m2": pin("m2") } });
    expect(Object.keys(both.pinnedMessages)).toEqual(["thread-1#m1", "thread-1#m2"]);
    const next = applyServerSettingsPatch(both, { pinnedMessages: { "thread-1#m1": null } });
    expect(next.pinnedMessages).toEqual({ "thread-1#m2": pin("m2") });
  });

  it("replaces the pinned skills whole, so an unpinned skill stays away", () => {
    const pinned = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { pinnedSkills: ["a", "b"] });
    expect(applyServerSettingsPatch(pinned, { pinnedSkills: ["b"] }).pinnedSkills).toEqual(["b"]);
  });

  it("replaces the sidebar tabs whole, so deleted tabs and assignments stay deleted", () => {
    const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      sidebarTabs: {
        tabs: [{ id: "monitors", name: "Monitors", rules: [] }],
        assignments: { "environment:thread-1": "monitors", "environment:thread-2": "default" },
        defaultTab: {},
      },
    });
    const next = applyServerSettingsPatch(saved, {
      sidebarTabs: {
        tabs: [],
        assignments: { "environment:thread-2": "default" },
        defaultTab: {},
      },
    });
    expect(next.sidebarTabs).toEqual({
      tabs: [],
      assignments: { "environment:thread-2": "default" },
      defaultTab: {},
    });
  });

  it("replaces the icons of the provider kinds whole, so a reset icon stays gone", () => {
    const icon = { kind: "emoji", emoji: "🧪" } as const;
    const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerTypeIcons: { claudeAgent: icon, codex: icon },
    });
    const next = applyServerSettingsPatch(saved, { providerTypeIcons: { codex: icon } });
    expect(next.providerTypeIcons).toEqual({ codex: icon });
    expect(applyServerSettingsPatch(next, {}).providerTypeIcons).toEqual({ codex: icon });
  });

  it("sets one background network kind on the server's own record, so quick switches keep each other", () => {
    const kind = (contact: "telemetry" | "kitshn", blocked: boolean) => ({
      setBackgroundNetworkKind: { contact, blocked },
    });
    // Telemetry on, then off again, then kitshn off: each switch the client sent before the
    // server's settings came back. The last one carries no telemetry choice of its own.
    const settled = [
      kind("telemetry", false),
      kind("telemetry", true),
      kind("kitshn", true),
    ].reduce(applyServerSettingsPatch, DEFAULT_SERVER_SETTINGS);
    expect(settled.backgroundNetworkOverrides).toEqual({
      appUpdates: "allow",
      providerUpdates: "allow",
    });
    // Another environment keeps its own other kinds: the switch names one kind only.
    const other = applyServerSettingsPatch(
      { ...DEFAULT_SERVER_SETTINGS, backgroundNetworkOverrides: { telemetry: "allow" } },
      kind("kitshn", false),
    );
    expect(other.backgroundNetworkOverrides).toEqual({ telemetry: "allow", kitshn: "allow" });
  });

  it("replaces background network overrides whole, so a removed override stays removed", () => {
    const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundNetworkOverrides: { kitshn: "allow", telemetry: "block" },
    });
    const next = applyServerSettingsPatch(saved, {
      backgroundNetworkOverrides: { kitshn: "allow" },
    });
    expect(next.backgroundNetworkOverrides).toEqual({ kitshn: "allow" });
  });

  it("reads the background network guard from a settings file, blocking when unreadable", () => {
    const cases: ReadonlyArray<readonly [string | undefined, boolean, boolean]> = [
      // [settings file, kitshn allowed, telemetry allowed]
      // Undefined is a file that could not be read.
      [undefined, false, false],
      ["not json", false, false],
      ["{}", true, false],
      ['{"backgroundNetworkOverrides":{}}', false, false],
      ['{"blockBackgroundNetwork":false}', true, true],
      ['{"backgroundNetworkOverrides":{"kitshn":"allow"}}', true, false],
      [
        '{"blockBackgroundNetwork":false,"backgroundNetworkOverrides":{"telemetry":"block"}}',
        true,
        false,
      ],
    ];
    for (const [file, kitshn, telemetry] of cases) {
      expect([
        persistedAllowsBackgroundNetwork(file, "kitshn", undefined),
        persistedAllowsBackgroundNetwork(file, "telemetry", undefined),
      ]).toEqual([kitshn, telemetry]);
    }
  });

  effectIt.effect(
    "reads a missing settings file as the defaults, and any other read error as blocked",
    () =>
      Effect.gen(function* () {
        const readWith = (_tag: "NotFound" | "PermissionDenied") =>
          readPersistedServerSettings(
            FileSystem.makeNoop({
              readFileString: (path) =>
                Effect.fail(
                  PlatformError.systemError({
                    _tag,
                    module: "FileSystem",
                    method: "readFileString",
                    pathOrDescriptor: path,
                  }),
                ),
            }),
            "/settings.json",
          );
        // A fresh install, where the server has not written the file yet.
        const missing = yield* readWith("NotFound");
        const unreadable = yield* readWith("PermissionDenied");
        expect(persistedAllowsBackgroundNetwork(missing, "appUpdates", undefined)).toBe(true);
        expect(persistedAllowsBackgroundNetwork(unreadable, "appUpdates", undefined)).toBe(false);
      }),
  );

  it("lays a managed policy's background settings over the file, like the server", () => {
    const managed = (value: unknown, locked: boolean) => ({
      organization: "Example Corp",
      settings: { backgroundNetworkOverrides: { value, locked } },
    });
    // A lock replaces even the empty file's defaults; a default fills only a missing key.
    expect(persistedAllowsBackgroundNetwork("{}", "appUpdates", managed({}, true))).toBe(false);
    expect(persistedAllowsBackgroundNetwork("{}", "appUpdates", managed({}, false))).toBe(false);
    expect(
      persistedAllowsBackgroundNetwork(
        '{"backgroundNetworkOverrides":{"appUpdates":"allow"}}',
        "appUpdates",
        managed({}, false),
      ),
    ).toBe(true);
    expect(
      persistedAllowsBackgroundNetwork(
        '{"backgroundNetworkOverrides":{"appUpdates":"allow"}}',
        "appUpdates",
        managed({}, true),
      ),
    ).toBe(false);
  });

  it("applies a managed lock of one kind, and leaves the other kinds to the file", () => {
    const lockKind = (contact: string, value: "allow" | "block") => ({
      organization: "Example Corp",
      settings: { [`backgroundNetworkOverrides.${contact}`]: { value, locked: true } },
    });
    const appUpdatesBlocked = lockKind("appUpdates", "block");
    expect(persistedAllowsBackgroundNetwork("{}", "appUpdates", appUpdatesBlocked)).toBe(false);
    expect(persistedAllowsBackgroundNetwork("{}", "kitshn", appUpdatesBlocked)).toBe(true);
    const connectAllowed = lockKind("connect", "allow");
    expect(persistedAllowsBackgroundNetwork("{}", "connect", connectAllowed)).toBe(true);
    expect(
      persistedAllowsBackgroundNetwork(
        '{"backgroundNetworkOverrides":{}}',
        "connect",
        connectAllowed,
      ),
    ).toBe(true);
    expect(persistedAllowsBackgroundNetwork("{}", "telemetry", connectAllowed)).toBe(false);
  });

  it("lays a managed default of one kind over the recommended kinds, as the server does", () => {
    const kitshnOff = {
      organization: "Example Corp",
      settings: { "backgroundNetworkOverrides.kitshn": { value: "block", locked: false } },
    };
    for (const file of ["{}", '{"environmentName":"x"}']) {
      expect(persistedAllowsBackgroundNetwork(file, "kitshn", kitshnOff)).toBe(false);
      expect(persistedAllowsBackgroundNetwork(file, "appUpdates", kitshnOff)).toBe(true);
    }
    // A record in the file stays whole.
    expect(
      persistedAllowsBackgroundNetwork(
        '{"backgroundNetworkOverrides":{"kitshn":"allow"}}',
        "kitshn",
        kitshnOff,
      ),
    ).toBe(true);
  });

  it("lets a managed policy block a kind that the settings file allows", () => {
    const allowAll = '{"blockBackgroundNetwork":false}';
    const policy = { organization: "Example Corp", limits: { telemetry: false } };
    expect(persistedAllowsBackgroundNetwork(allowAll, "telemetry", policy)).toBe(false);
    expect(persistedAllowsBackgroundNetwork(allowAll, "kitshn", policy)).toBe(true);
  });

  it("keeps runInBackground through global and project script saves", () => {
    const projectId = ProjectId.make("project-background");
    const script = {
      id: "nav",
      name: "Navgator",
      command: "bash nav.sh",
      icon: "play" as const,
      runOnWorktreeCreate: false,
      runInBackground: true,
    };
    const saved = applyServerSettingsPatch(FOLDED_SERVER_SETTINGS, {
      globalScripts: [script],
      projectScriptOverrides: { [projectId]: [script] },
    });
    expect(saved.globalScripts).toEqual([script]);
    expect(resolveProjectScripts(saved, { id: projectId, scripts: [] })).toEqual([script]);
  });
});
