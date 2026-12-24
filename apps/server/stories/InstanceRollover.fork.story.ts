import { assert, describe, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";

import {
  FIRST,
  instanceSnapshot,
  makeRolloverStory,
  MODEL,
  SECOND,
} from "../testkit/InstanceRolloverKit.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const HOUR_MS = 60 * 60_000;
const model = { instanceId: FIRST, model: MODEL };
/** Both instances share their conversation folder, so each resumes the other's sessions. */
const claude = {
  driver: "claudeAgent",
  continuationKey: "shared",
  scriptResumeThread: true,
  supportsResumeTurn: true,
} as const;
const providers = { first: claude, second: claude };

const setup = (
  name: string,
  options: Omit<Parameters<typeof makeRolloverStory>[0], "name"> = {},
) => {
  const kit = makeRolloverStory({ name, ...options });
  const story = Story.make({ name, defaultModel: model, providers, extension: kit.extension });
  return { ...kit, story, first: story.providers.first, second: story.providers.second };
};

type ThreadRef = ReturnType<typeof Thread.ref>;
type Ops = ReturnType<typeof setup>["first"];

const limited = (thread: ThreadRef, resetInMs?: number) =>
  Story.emit(
    Provider.turnFailed(thread, {
      message: "Usage limit reached",
      class: "usage_limit",
      code: "usage_limit",
      ...(resetInMs === undefined ? {} : { resetInMs }),
    }),
  );

/** `to` resumes the native session that the thread began on the first instance. */
const resumesOn = (thread: ThreadRef, to: Ops) => [
  Story.call(to.resumeThread, { threadId: thread, nativeThreadId: /^native:first:/ }),
  Story.succeed(to.resumeThread),
  Story.call(to.resumeTurn, { threadId: thread }),
  Story.succeed(to.resumeTurn),
  Story.emit(Provider.turnRunning(thread)),
];
const unloads = (thread: ThreadRef, from: Ops) => [
  Story.call(from.unloadThread, { threadId: thread }),
  Story.succeed(from.unloadThread),
];

const instancesOf = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.map((run) => run.providerInstanceId);

describe("Fork spec: continue on another instance at a usage limit", () => {
  it.effect(
    "moves the same conversation, waits while all are full, and takes the first room",
    () => {
      const { story, first, second, sweep } = setup("rollover-journey");
      const t1 = Thread.ref("journey");
      return story(
        Story.runningTurn(t1, "long work"),
        limited(t1, 3 * HOUR_MS),
        sweep,
        unloads(t1, first),
        resumesOn(t1, second),

        // The second one stays full for longer, so the first one has room first.
        Story.advance("1 hour"),
        limited(t1, 5 * HOUR_MS),
        sweep,
        Story.advance("119 minutes"),
        sweep,
        Story.runs(t1, ["failed", "failed"]),

        Story.advance("1 minute"),
        sweep,
        resumesOn(t1, first),
        Story.emit(Provider.turnCompleted(t1)),
        sweep,
        Story.runs(t1, ["failed", "failed", "completed"]),
        Story.projection(t1, (p) => {
          assert.deepEqual(instancesOf(p), [FIRST, SECOND, FIRST]);
          assert.equal(p.thread.providerInstanceId, FIRST);
        }),
      );
    },
  );

  it.effect(
    "continues one failed run once, with racing sweeps, a restart and upstream's recovery",
    () => {
      const { story, first, second, sweep, racingSweeps } = setup("rollover-once", {
        autoResume: true,
        snooze: true,
      });
      const t1 = Thread.ref("once");
      return story(
        Story.runningTurn(t1, "long work"),
        limited(t1, HOUR_MS),
        racingSweeps,
        sweep,
        Story.projection(t1, (p) => {
          assert.isNull(p.thread.limitRecovery ?? null, "the switch wins over arming");
          assert.isNull(p.thread.snoozedUntil ?? null, "the switch wins over snoozing");
        }),
        Story.runs(t1, ["failed", "starting"]),

        // The server dies before the provider took the continuation, so the run is still owed one.
        Story.call(first.unloadThread, { threadId: t1 }),
        Story.reconcile("startup", { abortInFlightCalls: true }),
        Story.runs(t1, ["failed", "cancelled"]),
        racingSweeps,
        sweep,
        resumesOn(t1, second),
        Story.emit(Provider.turnCompleted(t1)),

        // The reset of the first instance finds nothing left to resume.
        Story.advance("2 hours"),
        sweep,
        racingSweeps,
        Story.runs(t1, ["failed", "cancelled", "completed"]),
      );
    },
  );

  it.effect("holds an instance that named no reset time for five hours", () => {
    const { story, first, second, sweep } = setup("rollover-no-reset");
    const t1 = Thread.ref("no-reset");
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1),
      sweep,
      unloads(t1, first),
      resumesOn(t1, second),
      limited(t1),
      sweep,
      Story.advance("299 minutes"),
      sweep,
      Story.runs(t1, ["failed", "failed"]),
      Story.advance("1 minute"),
      sweep,
      resumesOn(t1, first),
      Story.runs(t1, ["failed", "failed", "running"]),
    );
  });

  it.effect("lets upstream resume the present instance when it has room first", () => {
    const { story, first, sweep, providersReport } = setup("rollover-present");
    const t1 = Thread.ref("present");
    return story(
      providersReport(
        instanceSnapshot(SECOND, {
          usageLimits: {
            checkedAt: "1970-01-01T00:00:00.000Z",
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Session",
                usedPercent: 100,
                resetsAt: "1970-01-01T09:00:00.000Z",
              },
            ],
          },
        }),
      ),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.projection(t1, (p) => assert.isTrue(p.thread.limitRecovery?.autoResume)),
      Story.advance("1 hour"),
      sweep,
      Story.call(first.resumeThread, { threadId: t1 }),
      Story.succeed(first.resumeThread),
      Story.turnStarts(t1, /Continue where you left off/, { provider: first }),
      Story.projection(t1, (p) => assert.deepEqual(instancesOf(p), [FIRST, FIRST])),
    );
  });

  it.effect("keeps queued messages behind the continued run, and moves them along", () => {
    const { story, first, second, sweep } = setup("rollover-queue");
    const t1 = Thread.ref("queue");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "next one", { modelSelection: model })),
      Story.when(Thread.queue(t1, "last one", { modelSelection: model })),
      limited(t1, HOUR_MS),
      sweep,
      unloads(t1, first),
      resumesOn(t1, second),
      Story.runs(t1, ["failed", "queued", "queued", "running"]),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "next one", { provider: second }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "last one", { provider: second }),
    );
  });

  it.effect.each([
    ["stopped by a person", (t: ThreadRef) => Thread.stop(t)],
    ["archived", (t: ThreadRef) => Thread.archive(t)],
    ["settled", (t: ThreadRef) => Thread.settle(t)],
    [
      "moved to another instance by hand",
      (t: ThreadRef) => Thread.switchProvider(t, { ...model, instanceId: SECOND }),
    ],
  ] as const)("does not continue a thread that is %s", ([state, command]) => {
    const { story, sweep } = setup(`rollover-not-${state.replaceAll(" ", "-")}`);
    const t1 = Thread.ref(state.replaceAll(" ", "-"));
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      Story.when(command(t1)),
      sweep,
      Story.advance("2 hours"),
      sweep,
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect("does not continue a thread with an open question", () => {
    const { story, sweep } = setup("rollover-question");
    const t1 = Thread.ref("question");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.emit(Provider.userInputRequest(t1, { id: "ask", responseMode: "message" })),
      limited(t1, HOUR_MS),
      sweep,
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect("tells the switch in one line of the timeline", () => {
    const { story, first, second, sweep, providersReport } = setup("rollover-line");
    const t1 = Thread.ref("line");
    return story(
      providersReport(
        instanceSnapshot(FIRST, { displayName: "First" }),
        instanceSnapshot(SECOND, { displayName: "Second" }),
      ),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      unloads(t1, first),
      resumesOn(t1, second),
      Story.projection(t1, (p) => {
        const lines = p.turnItems.flatMap((item) => (item.type === "notification" ? [item] : []));
        assert.lengthOf(lines, 1);
        assert.deepInclude(lines[0]?.source, {
          instanceRollover: {
            from: "First",
            to: "Second",
            fullUntil: "1970-01-01T01:00:00.000Z",
          },
        });
      }),
    );
  });

  it.effect("does nothing while the setting is off", () => {
    const { story, sweep } = setup("rollover-off", { rollover: { enabled: false } });
    const t1 = Thread.ref("off");
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.runs(t1, ["failed"]),
      Story.projection(t1, (p) => assert.isNull(p.thread.limitRecovery ?? null)),
    );
  });

  describe("delegated threads", () => {
    const delegated = (name: string) => {
      const kit = setup(name);
      const parent = Thread.ref(`${name}-parent`);
      const child = Thread.ref(`${name}-child`);
      const waits = Story.projection(parent, (p) => {
        assert.lengthOf(p.subagents, 1);
        assert.isNull(p.subagents[0]?.result);
        assert.isFalse(p.messages.some((message) => message.delegatedCompletion !== undefined));
      });
      const childLimited = [
        Story.runningTurn(parent, "Delegate the work"),
        Story.when(Thread.delegate(parent, "Do the work", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Do the work/),
        Story.emit(Provider.turnCompleted(parent)),
        limited(child, HOUR_MS),
      ].flat();
      const parentHears = (status: string, result: string) =>
        Story.projection(parent, (p) => {
          assert.lengthOf(p.subagents, 1);
          assert.equal(p.subagents[0]?.status, status);
          assert.equal(p.subagents[0]?.result, result);
          assert.lengthOf(
            p.messages.filter((message) => message.delegatedCompletion !== undefined),
            1,
          );
        });
      return { ...kit, parent, child, waits, childLimited, parentHears };
    };

    it.effect("the parent hears one result, after the child switched", () => {
      const { story, first, second, sweep, parent, child, waits, childLimited, parentHears } =
        delegated("rollover-child");
      return story(
        childLimited,
        waits,
        sweep,
        unloads(child, first),
        resumesOn(child, second),
        sweep,
        waits,
        Story.emit(Provider.assistantMessage(child, "THE_ANSWER")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /THE_ANSWER/),
        parentHears("completed", "THE_ANSWER"),
      );
    });

    it.effect("the parent hears one result when upstream resumes the child at its reset", () => {
      const { story, first, second, sweep, parent, child, waits, childLimited, parentHears } =
        delegated("rollover-child-present");
      return story(
        childLimited,
        sweep,
        unloads(child, first),
        resumesOn(child, second),
        // Both are full, and the second one, where the child is now, has room first.
        limited(child, HOUR_MS / 2),
        sweep,
        waits,
        Story.advance("30 minutes"),
        sweep,
        Story.call(second.resumeThread, { threadId: child }),
        Story.succeed(second.resumeThread),
        Story.turnStarts(child, /Continue where you left off/, { provider: second }),
        waits,
        Story.emit(Provider.assistantMessage(child, "THE_ANSWER")),
        Story.emit(Provider.turnCompleted(child)),
        Story.call(first.resumeThread, { threadId: parent }),
        Story.succeed(first.resumeThread),
        Story.turnStarts(parent, /THE_ANSWER/),
        parentHears("completed", "THE_ANSWER"),
      );
    });

    it.effect("a follow-up keeps its own task through the switch", () => {
      const { story, first, second, sweep, parent, child } = delegated("rollover-follow-up");
      return story(
        Story.runningTurn(parent, "Delegate the work"),
        Story.when(Thread.delegate(parent, "Do the work", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Do the work/),
        Story.emit(Provider.turnCompleted(child)),
        // The parent still runs, so each result reaches it as a steer.
        Story.call(first.steerTurn, { threadId: parent, delegatedCompletion: true }),
        Story.succeed(first.steerTurn),
        Story.when(
          Thread.send(child, "One more thing", {
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: parent,
          }),
        ),
        Story.turnStarts(child, /One more thing/),
        limited(child, HOUR_MS),
        sweep,
        unloads(child, first),
        resumesOn(child, second),
        sweep,
        Story.emit(Provider.assistantMessage(child, "THE_ANSWER")),
        Story.emit(Provider.turnCompleted(child)),
        Story.call(first.steerTurn, { threadId: parent, text: /THE_ANSWER/ }),
        Story.succeed(first.steerTurn),
        Story.projection(parent, (p) => {
          assert.deepEqual(p.subagents.map((task) => [task.status, task.result]).at(-1), [
            "completed",
            "THE_ANSWER",
          ]);
          assert.lengthOf(p.subagents, 2);
        }),
      );
    });

    it.effect("the parent hears the failure once the child no longer goes on by itself", () => {
      const { story, sweep, parent, waits, childLimited, providersReport, setRollover } =
        delegated("rollover-child-released");
      return story(
        providersReport(instanceSnapshot(SECOND, { auth: { status: "unauthenticated" } })),
        childLimited,
        // Signed out, the second one cannot take over, but the first one has room at its reset.
        sweep,
        waits,
        setRollover({ enabled: false }),
        sweep,
        Story.turnStarts(parent),
        Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "failed")),
      );
    });
  });
});
