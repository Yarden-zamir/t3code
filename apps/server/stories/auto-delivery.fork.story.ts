import { assert, describe, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

/**
 * Fork: a pinned skill sent from a thread menu cannot know whether that thread steers, so it
 * sends `auto` where the person steers by default. `auto` must never lose it or stop the work.
 */
describe("Fork spec: automatic delivery of a message to a thread that is not open", () => {
  const story = Story.make({ name: "auto-delivery" });
  // Like the ACP agents: no steering, but an interrupt with a restart, which "steer" would use.
  const restartOnly = Story.make({
    name: "auto-delivery-restart-only",
    providers: {
      codex: {
        driver: "codex",
        capabilities: {
          turns: {
            supportsActiveSteering: false,
            supportsInterrupt: true,
            supportsSteeringByInterruptRestart: true,
            supportsQueuedMessages: true,
          },
        },
      },
    },
  });
  const t1 = Thread.ref("auto-delivery");
  const sendSkill = Thread.send(t1, "$demo-skill", {
    deliveryIntent: "auto",
    creationSource: "web",
  });

  it.effect("steers a working thread once and keeps its turn", () =>
    story(
      Story.runningTurn(t1, "work"),
      Story.when(sendSkill),
      Story.call(Provider.steerTurn, { threadId: t1, text: "$demo-skill" }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed"]),
    ),
  );

  it.effect("queues behind a turn that cannot be steered, without an interrupt", () =>
    restartOnly(
      Story.runningTurn(t1, "work"),
      Story.when(sendSkill),
      Story.runs(t1, ["running", "queued"]),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "$demo-skill"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed"]),
    ),
  );

  it.effect("leaves a pending approval open and reaches the agent once", () =>
    story(
      Story.runningTurn(t1, "work"),
      Story.emit(Provider.approvalRequest(t1, { id: "approval" })),
      Story.when(sendSkill),
      Story.call(Provider.steerTurn, { threadId: t1, text: "$demo-skill" }),
      Story.succeed(Provider.steerTurn),
      Story.projection(t1, (p) => {
        assert.deepEqual(
          p.runtimeRequests.map((request) => request.status),
          ["pending"],
        );
        assert.lengthOf(
          p.messages.filter((message) => message.text === "$demo-skill"),
          1,
        );
      }),
    ),
  );
});
