/// <reference lib="dom" />
// oxlint-disable effecttsgo/node-builtin-import -- Reads the stand-in agent to put it in a project.
/** Fork: a chat whose replies the scenario writes itself, for the keyboard cursor. */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import type { ScriptedReply } from "./reading-agent.ts";
import { makeState, rpcClient, runPromise, type T3, type T3Thread } from "./t3.ts";

const PLAN = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="110">
<rect width="100" height="100" x="5" y="5" fill="#7a5"/>
<rect width="100" height="100" x="110" y="5" fill="#c55"/>
<rect width="100" height="100" x="215" y="5" fill="#5a7"/></svg>`;
const INSTANCE = ProviderInstanceId.make("scenario-reading-agent");

/** Starts a thread with the first prompt and sends the others. Each prompt is a key of `replies`. */
export async function readingThread(input: {
  readonly t3: T3;
  readonly baseUrl: string;
  readonly title: string;
  readonly replies: Readonly<Record<string, ScriptedReply>>;
  readonly prompts: ReadonlyArray<string>;
}): Promise<T3Thread> {
  const agent = await NodeFSP.readFile(new URL("reading-agent.ts", import.meta.url), "utf8");
  const project = await input.t3.project("garden", {
    "README.md": "# Garden\n\nThree beds and a shed.\n",
    "plan.svg": PLAN,
    "agent/reading-agent.ts": agent,
    "agent/replies.json": JSON.stringify(input.replies),
  });
  await runPromise(
    Effect.gen(function* () {
      const client = yield* rpcClient(T3_HOME, input.baseUrl);
      yield* client["server.updateSettings"]({
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: INSTANCE,
          instance: {
            driver: ProviderDriverKind.make("acpRegistry"),
            displayName: "Garden",
            enabled: true,
            config: {
              source: "local",
              commandPath: process.execPath,
              commandArgs: [NodePath.join(project, "agent/reading-agent.ts")],
            },
          },
        },
      });
    }).pipe(Effect.scoped),
  );
  const { cli } = makeState(T3_HOME);
  const turn = async (args: ReadonlyArray<string>) =>
    JSON.parse((await runPromise(cli(["thread", ...args, "--wait", "--json"]))).stdout) as T3Thread;
  const [first = "", ...rest] = input.prompts;
  const { threadId } = await turn([
    "start",
    project,
    first,
    "--title",
    input.title,
    "--provider",
    INSTANCE,
    "--model",
    "default",
  ]);
  for (const prompt of rest) await turn(["send", threadId, prompt]);
  return { threadId };
}

/**
 * The text at the cursor, and the lower edge of its last line beside the top of the composer. Runs
 * in the page. An older app paints its cursor as a highlight and does not select.
 */
export function readCursor() {
  const highlight = [...(CSS.highlights.get("timeline-cursor") ?? [])][0];
  const selection = getSelection();
  const range = document.createRange();
  if (highlight) {
    range.setStart(highlight.startContainer, highlight.startOffset);
    range.setEnd(highlight.endContainer, highlight.endOffset);
  } else if (selection?.rangeCount) {
    const live = selection.getRangeAt(0);
    range.setStart(live.startContainer, live.startOffset);
    range.setEnd(live.endContainer, live.endOffset);
  }
  const text = range.toString().replace(/\s+/g, " ").trim();
  range.collapse(false);
  const composer = document.querySelector("[data-chat-composer-stack]")!.getBoundingClientRect();
  return { text, end: Math.round(range.getBoundingClientRect().bottom), composer: composer.top };
}
