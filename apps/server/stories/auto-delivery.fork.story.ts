import { assert, describe, it } from "@effect/vitest";
import { ChatAttachmentId, ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

/**
 * Fork: a pinned skill waits its turn. It is queued behind a running turn, and also while the
 * client does not know the thread's state, so the queue must start at once in an idle thread.
 */
describe("Fork spec: a pinned skill waits its turn", () => {
  const steers = Story.make({ name: "skill-queue" });
  // Like the ACP agents: no steering, but an interrupt with a restart.
  const restartOnly = Story.make({
    name: "skill-queue-restart-only",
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
  const t1 = Thread.ref("skill-queue");
  const image = ChatImageAttachment.make({
    type: "image",
    id: ChatAttachmentId.make("skill-image-12345678-1234-1234-1234-123456789abc"),
    name: "screen.png",
    mimeType: "image/png",
    sizeBytes: 1,
  });
  const otherModel = { instanceId: ProviderInstanceId.make("codex"), model: "other" };

  for (const [provider, story] of [
    ["steers", steers],
    ["restarts", restartOnly],
  ] as const) {
    for (const [what, options] of [
      ["text", {}],
      ["an image", { attachments: [image] }],
      ["a changed model", { modelSelection: otherModel }],
    ] as const) {
      it.effect(`with ${what}, runs after the turn of a provider that ${provider}`, () =>
        story(
          Story.runningTurn(t1, "work"),
          Story.when(Thread.queue(t1, "$demo-skill", options)),
          Story.runs(t1, ["running", "queued"]),
          Story.emit(Provider.turnCompleted(t1)),
          Story.turnStarts(t1, "$demo-skill"),
          Story.emit(Provider.turnCompleted(t1)),
          Story.runs(t1, ["completed", "completed"]),
        ),
      );
    }
  }

  it.effect("starts at once in an idle thread", () =>
    steers(
      Story.when(Thread.create(t1)),
      Story.when(Thread.queue(t1, "$demo-skill")),
      Story.turnStarts(t1, "$demo-skill"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed"]),
    ),
  );

  it.effect("leaves a pending approval open", () =>
    steers(
      Story.runningTurn(t1, "work"),
      Story.emit(Provider.approvalRequest(t1, { id: "approval" })),
      Story.when(Thread.queue(t1, "$demo-skill")),
      Story.projection(t1, (p) => {
        assert.deepEqual(
          p.runtimeRequests.map((request) => request.status),
          ["pending"],
        );
        assert.deepEqual(
          p.runs.map((run) => run.status),
          ["running", "queued"],
        );
      }),
    ),
  );
});
