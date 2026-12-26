import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { isModelSelectionUnavailable } from "../features/modelPicker/modelOptions.ts";
import { newChatDraftAtom, updateNewChat } from "./newChat.ts";
import { keepFirstAccount } from "./newChatAccount.ts";
import { appAtomRegistry } from "./registry.ts";

const IDS = ["claudeAgent", "second", "third"];
interface Change {
  readonly second?: object;
  readonly order?: ReadonlyArray<string>;
  readonly grouped?: boolean;
  readonly defaultOn?: string;
}
/** First is signed out, Second and Third are ready, all in one group. The default is Third. */
const configOf = ({ second, order = IDS, grouped = true, defaultOn = "third" }: Change) =>
  ({
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        second: { driver: "claudeAgent", ...second },
        third: { driver: "claudeAgent" },
      },
      instanceRollover: {
        enabled: false,
        groups: grouped ? [{ id: "g", name: "Claude", instanceIds: order }] : [],
      },
      defaultModelSelection: { instanceId: defaultOn, model: "opus" },
    },
    providers: IDS.map((instanceId, index) => ({
      instanceId,
      driver: "claudeAgent",
      enabled: true,
      installed: true,
      auth: { status: index === 0 ? "unauthenticated" : "authenticated" },
      // Second has no Opus, so a default of that model takes one of its own there.
      models: [{ slug: index === 1 ? "haiku" : "opus", name: "", isCustom: false }],
      ...(index === 1 ? second : {}),
    })),
  }) as unknown as ServerConfig;

/** What a new chat on Second does with each event. The mocks belong to the file that runs this. */
export function newChatAccountCases(
  setConfig: (config: ServerConfig) => void,
  sendOn: (threadId: "unpicked" | "picked") => Promise<{ instanceId: string; model: string }>,
) {
  const keep = (config: ServerConfig) => {
    setConfig(config);
    const { environmentId, projectId } = appAtomRegistry.get(newChatDraftAtom)!;
    keepFirstAccount(config, {
      id: projectId,
      environmentId,
      title: "",
      workspaceRoot: "",
    } as unknown as EnvironmentProject);
  };
  const toThird: Change = { order: ["third", "second", "claudeAgent"] };
  const otherProject = () => updateNewChat({ projectId: ProjectId.make("other") });
  // The saved draft comes back as a new object when the app was closed in the background.
  const background = () =>
    appAtomRegistry.set(
      newChatDraftAtom,
      JSON.parse(JSON.stringify(appAtomRegistry.get(newChatDraftAtom))),
    );
  type Row = readonly [string, Change, string, boolean, (() => void)?];
  it.each<Row>([
    ["signs out", { second: { auth: { status: "unauthenticated" } } }, "second", false],
    ["is turned off", { second: { enabled: false } }, "second", true],
    ["is uninstalled", { second: { installed: false } }, "second", true],
    ["moves in its group", toThird, "second", false],
    ["leaves with its group", { grouped: false }, "second", false],
    ["is no default any more", { defaultOn: "claudeAgent" }, "second", false],
    ["waits in the background", toThird, "second", false, background],
    ["gives way to a new project", toThird, "third", false, otherProject],
  ])("the first account of a new chat %s", async (...row) => {
    const [, change, expected, isBlocked, event] = row as unknown as Row;
    keep(configOf({}));
    event?.();
    const config = configOf(change);
    keep(config);
    const sent = await sendOn("unpicked");
    expect(sent.instanceId).toBe(expected);
    expect(sent.model).toBe(expected === "second" ? "haiku" : "opus");
    expect(isModelSelectionUnavailable(config, sent as never, null)).toBe(isBlocked);
  });

  it("a new chat sends a pick instead, and people without groups notice nothing", async () => {
    keep(configOf({}));
    expect((await sendOn("picked")).instanceId).toBe("claudeAgent");
    otherProject();
    keep(configOf({ grouped: false }));
    keep(configOf({ grouped: false, defaultOn: "claudeAgent", second: { enabled: false } }));
    expect(appAtomRegistry.get(newChatDraftAtom)?.firstModel).toBeUndefined();
    expect((await sendOn("unpicked")).instanceId).toBe("third");
  });
}
