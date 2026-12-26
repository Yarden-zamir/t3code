import { assert, describe, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ACCOUNT_OPTION_ID } from "@t3tools/shared/forkAccountOption";

import {
  FIRST,
  instanceSnapshot,
  latestRunId,
  makeRolloverStory,
  MODEL,
  type PersonAction,
  SECOND,
  type ThreadAction,
} from "../testkit/InstanceRolloverKit.ts";
import { Provider, type Steps, Story, Thread } from "../testkit/story/Story.ts";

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

const signedOut = instanceSnapshot(SECOND, { auth: { status: "unauthenticated" } });

const resetAt = (hours: number) => `1970-01-01T0${hours}:00:00.000Z`;
const cancelAutoResume: ThreadAction = (thread) => ({
  type: "thread.metadata.update",
  limitRecovery: { runId: latestRunId(thread), resetAt: resetAt(1), autoResume: false },
});
/** What "Snooze until reset" and "Wake now" send. */
const snoozeUntilReset =
  (snooze: boolean): ThreadAction =>
  (thread) => ({
    type: "thread.metadata.update",
    limitRecovery: { runId: latestRunId(thread), resetAt: resetAt(1), snooze },
  });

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
        sweep,
        racingSweeps,
        Story.projection(t1, (p) =>
          assert.isNull(p.thread.snoozedUntil ?? null, "the switch ends the snooze of the limit"),
        ),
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

  const personActions: ReadonlyArray<readonly [string, PersonAction]> = [
    ["stops it", () => ({ type: "thread.stop" })],
    ["archives it", () => ({ type: "thread.archive" })],
    ["settles it", () => ({ type: "thread.settle" })],
    ["snoozes it", () => ({ type: "thread.snooze", snoozedUntil: resetAt(9) })],
    ["cancels auto-resume", cancelAutoResume],
    [
      "picks another model",
      () => ({ type: "thread.model-selection.set", modelSelection: { ...model, model: "other" } }),
    ],
    ["turns the setting off", { enabled: false }],
    ["takes the group apart", { groups: [] }],
  ];
  it.effect.each(personActions)(
    "a person who %s while the worker sends its continuation wins",
    ([label, action]) => {
      const { story, sweep, meanwhile } = setup(`rollover-race-${label.replaceAll(" ", "-")}`);
      const t1 = Thread.ref("race");
      return story(
        Story.runningTurn(t1, "long work"),
        limited(t1, HOUR_MS),
        meanwhile(label, () => action),
        sweep,
        Story.runs(t1, ["failed"]),
        sweep,
        Story.advance("2 hours"),
        sweep,
        Story.runs(t1, ["failed"]),
      );
    },
  );

  it.effect("a person resumes a waiting thread by hand, also where the rule would wait", () => {
    const { story, first, sweep, providersReport } = setup("rollover-by-hand");
    const t1 = Thread.ref("by-hand");
    return story(
      providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.when(Thread.continue(t1)),
      Story.call(first.resumeTurn, { threadId: t1 }),
      Story.succeed(first.resumeTurn),
      Story.runs(t1, ["failed", "running"]),
    );
  });

  it.effect("stops trying a day after the first refusal without a reset time", () => {
    const { story, first, second, sweep } = setup("rollover-give-up");
    const t1 = Thread.ref("give-up");
    const secondRefuses = [sweep, unloads(t1, first), resumesOn(t1, second), limited(t1)].flat();
    const fiveHoursLater = [
      Story.advance("5 hours"),
      sweep,
      resumesOn(t1, first),
      limited(t1),
      secondRefuses,
    ].flat();
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1),
      secondRefuses,
      ...[1, 2, 3, 4].map(() => fiveHoursLater),
      Story.advance("5 hours"),
      sweep,
      Story.advance("20 hours"),
      sweep,
      Story.runs(
        t1,
        Array.from({ length: 10 }, () => "failed" as const),
      ),
    );
  });

  it.effect("leaves a thread to upstream while no other instance has room", () => {
    const { story, first, sweep, providersReport } = setup("rollover-upstream", {
      autoResume: true,
      snooze: true,
    });
    const t1 = Thread.ref("armed");
    return story(
      providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.projection(t1, (p) => {
        assert.isTrue(p.thread.limitRecovery?.autoResume);
        assert.isNotNull(p.thread.snoozedUntil);
      }),
      Story.advance("1 hour"),
      sweep,
      Story.call(first.resumeThread, { threadId: t1 }),
      Story.succeed(first.resumeThread),
      Story.turnStarts(t1, /Continue where you left off/, { provider: first }),
    );
  });

  it.effect("neither arms nor resumes a thread that upstream leaves alone", () => {
    const { story, sweep, providersReport } = setup("rollover-only-switches");
    const t1 = Thread.ref("only-switches");
    return story(
      providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.advance("2 hours"),
      sweep,
      // The reset has passed, so upstream's setting and the person decide.
      providersReport(instanceSnapshot(SECOND)),
      sweep,
      Story.runs(t1, ["failed"]),
      Story.projection(t1, (p) => assert.isNull(p.thread.limitRecovery ?? null)),
    );
  });

  const waits = (name: string, autoResume: boolean) => {
    const kit = setup(name, { autoResume, snooze: true });
    const t1 = Thread.ref(name);
    const snoozedByLimit = [
      kit.providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      kit.sweep,
      Story.projection(t1, (p) => assert.isTrue(p.thread.limitRecovery?.snooze)),
    ].flat();
    return { ...kit, t1, snoozedByLimit, room: kit.providersReport(instanceSnapshot(SECOND)) };
  };

  it.effect.each([true, false])(
    "switches out of a snooze that the limit set, with auto-resume at %s",
    (autoResume) => {
      const { story, first, second, sweep, t1, snoozedByLimit, room } = waits(
        `rollover-limit-snooze-${autoResume}`,
        autoResume,
      );
      return story(
        snoozedByLimit,
        room,
        sweep,
        unloads(t1, first),
        resumesOn(t1, second),
        Story.projection(t1, (p) => assert.isNull(p.thread.snoozedUntil ?? null)),
      );
    },
  );

  it.effect("a person's Snooze until reset holds the switch until Wake now", () => {
    const { story, first, second, sweep, person, providersReport } = setup("rollover-wake");
    const t1 = Thread.ref("wake");
    return story(
      providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      person(t1, "snoozes until the reset", snoozeUntilReset(true)),
      providersReport(instanceSnapshot(SECOND)),
      sweep,
      Story.runs(t1, ["failed"]),
      person(t1, "wakes it", snoozeUntilReset(false)),
      sweep,
      unloads(t1, first),
      resumesOn(t1, second),
    );
  });

  it.effect("a person who cancelled auto-resume still wins after a snooze and a wake", () => {
    const { story, sweep, person, t1, snoozedByLimit, room } = waits("rollover-cancel-wake", true);
    return story(
      snoozedByLimit,
      person(t1, "cancels auto-resume", cancelAutoResume),
      person(t1, "wakes it", snoozeUntilReset(false)),
      person(t1, "snoozes until the reset", snoozeUntilReset(true)),
      person(t1, "wakes it again", snoozeUntilReset(false)),
      room,
      sweep,
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect("a person who snoozes again after the snooze of the limit holds the switch", () => {
    const { story, sweep, person, t1, snoozedByLimit, room } = waits(
      "rollover-snooze-twice",
      false,
    );
    return story(
      snoozedByLimit,
      person(t1, "wakes it", snoozeUntilReset(false)),
      person(t1, "snoozes until the reset", snoozeUntilReset(true)),
      room,
      sweep,
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect("a person who woke a thread and then stopped it wins", () => {
    const { story, sweep, person, t1, snoozedByLimit, room } = waits("rollover-wake-stop", false);
    return story(
      snoozedByLimit,
      person(t1, "wakes it", snoozeUntilReset(false)),
      Story.when(Thread.stop(t1)),
      room,
      sweep,
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect.each([true, false])(
    "a person's own snooze holds the switch until its end, with auto-resume at %s",
    (autoResume) => {
      const { story, second, sweep, person, t1, snoozedByLimit, room } = waits(
        `rollover-own-snooze-${autoResume}`,
        autoResume,
      );
      return story(
        snoozedByLimit,
        person(t1, "snoozes for half an hour", () => ({
          type: "thread.snooze",
          snoozedUntil: "1970-01-01T00:30:00.000Z",
        })),
        room,
        sweep,
        Story.runs(t1, ["failed"]),
        Story.advance("30 minutes"),
        sweep,
        resumesOn(t1, second),
      );
    },
  );

  it.effect(
    "does not switch after a person cancelled auto-resume in the snooze of the limit",
    () => {
      const { story, sweep, person, t1, snoozedByLimit, room } = waits("rollover-cancel", true);
      return story(
        snoozedByLimit,
        person(t1, "cancels auto-resume", cancelAutoResume),
        Story.projection(t1, (p) => assert.isTrue(p.thread.limitRecovery?.snooze)),
        room,
        sweep,
        Story.advance("2 hours"),
        sweep,
        Story.runs(t1, ["failed"]),
      );
    },
  );

  it.effect("tries a refused switch again with a growing pause, and never gives up", () => {
    const { story, second, sweep, refuseNext, refusalsLeft } = setup("rollover-refused");
    const t1 = Thread.ref("refused");
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1, 9 * HOUR_MS),
      refuseNext(1000),
      Array.from({ length: 60 }, () => [sweep, Story.advance("1 minute")]).flat(2),
      Story.projection(t1, () => {
        assert.isAtLeast(1000 - refusalsLeft(), 10, "tries in an hour");
        assert.isAtMost(1000 - refusalsLeft(), 20, "tries in an hour");
      }),
      Story.runs(t1, ["failed"]),
      refuseNext(0),
      Story.advance("5 minutes"),
      sweep,
      resumesOn(t1, second),
    );
  });

  it.effect("moves a queued message with the words it has at that moment", () => {
    const { story, first, second, sweep, meanwhile } = setup("rollover-queue-edit");
    const t1 = Thread.ref("queue-edit");
    let edits = 0;
    return story(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "next one", { modelSelection: model })),
      limited(t1, HOUR_MS),
      meanwhile("edits the queued message", () => (thread) => {
        edits += 1;
        return {
          type: "queued-run.edit",
          runId: thread.runs.find((run) => run.status === "queued")!.id,
          text: `edit ${edits}`,
        };
      }),
      sweep,
      unloads(t1, first),
      resumesOn(t1, second),
      Story.projection(t1, (p) => {
        const queued = p.runs.find((run) => run.status === "queued");
        assert.equal(queued?.providerInstanceId, SECOND);
        const message = p.messages.find((row) => row.id === queued?.userMessageId);
        assert.equal(message?.text, `edit ${edits}`);
      }),
    );
  });

  it.effect.each([
    ["a second", 1000],
    ["a year", 365 * 24 * HOUR_MS],
    // The empty date of some programs is 0001-01-01.
    ["1968 years", 1968 * 365.2425 * 24 * HOUR_MS],
  ] as const)("a reset time %s in the past counts as no reset time", ([, ms]) => {
    const { story, first, second, sweep } = setup(`rollover-past-reset-${ms}`);
    const t1 = Thread.ref("past-reset");
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1, -ms),
      sweep,
      unloads(t1, first),
      resumesOn(t1, second),
    );
  });

  it.effect("stops trying a day after a refusal whose reset time was a week in the past", () => {
    const { story, sweep, providersReport } = setup("rollover-past-reset-late");
    const t1 = Thread.ref("past-reset-late");
    return story(
      providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1, -7 * 24 * HOUR_MS),
      sweep,
      Story.advance("24 hours"),
      providersReport(instanceSnapshot(SECOND)),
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
      const parentHears = (results: number) =>
        Story.projection(parent, (p) => {
          assert.lengthOf(p.subagents, 1);
          assert.lengthOf(
            p.messages.filter((message) => message.delegatedCompletion !== undefined),
            results,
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
        parentHears(1),
      );
    });

    it.effect(
      "the parent hears a failure at once with no room, and the child never switches",
      () => {
        const { story, sweep, parent, child, childLimited, parentHears, providersReport } =
          delegated("rollover-child-no-room");
        return story(
          providersReport(signedOut),
          childLimited,
          Story.turnStarts(parent, /Usage limit reached/),
          providersReport(instanceSnapshot(SECOND)),
          sweep,
          Story.advance("30 minutes"),
          sweep,
          Story.runs(child, ["failed"]),
          Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "failed")),
          parentHears(1),
        );
      },
    );

    it.effect("the parent waits while the server refuses a switch that is due", () => {
      const { story, first, second, sweep, parent, child, waits, childLimited, refuseNext } =
        delegated("rollover-child-refused");
      return story(
        childLimited,
        refuseNext(3),
        Array.from({ length: 3 }, () => [sweep, waits, Story.advance("1 minute")]).flat(2),
        sweep,
        resumesOn(child, second),
        Story.emit(Provider.assistantMessage(child, "THE_ANSWER")),
        Story.emit(Provider.turnCompleted(child)),
        Story.call(first.resumeThread, { threadId: parent }),
        Story.succeed(first.resumeThread),
        Story.turnStarts(parent, /THE_ANSWER/),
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

    const releases: ReadonlyArray<
      readonly [string, (kit: ReturnType<typeof delegated>) => ReadonlyArray<Steps>]
    > = [
      ["the setting goes off", ({ setRollover }) => [setRollover({ enabled: false })]],
      ["the group is gone", ({ setRollover }) => [setRollover({ groups: [] })]],
      [
        "the setting goes off and the server restarts",
        ({ setRollover }) => [setRollover({ enabled: false }), Story.reconcile("startup")],
      ],
      [
        "a person cancels auto-resume",
        ({ person, child }) => [person(child, "cancels", cancelAutoResume)],
      ],
      ["a person settles the child", ({ child }) => [Story.when(Thread.settle(child))]],
      ["a person deletes the child", ({ child }) => [Story.when(Thread.delete(child))]],
      ["the other instance fills up", ({ providersReport }) => [providersReport(signedOut)]],
    ];
    it.effect.each(releases)(
      "the parent hears one failure when %s before the switch",
      ([label, steps]) => {
        const kit = delegated(`rollover-release-${label}`.replaceAll(" ", "-"));
        const { story, sweep, parent, child, waits, childLimited, parentHears } = kit;
        return story(
          childLimited,
          waits,
          ...steps(kit),
          sweep,
          Story.turnStarts(parent),
          Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "failed")),
          parentHears(1),
          Story.emit(Provider.turnCompleted(parent)),
          kit.providersReport(instanceSnapshot(SECOND)),
          sweep,
          Story.advance("2 hours"),
          sweep,
          label.includes("deletes") ? [] : Story.runs(child, ["failed"]),
        );
      },
    );
  });
});

describe("Fork spec: a group is chosen, and not one account", () => {
  const full = (instanceId: typeof FIRST) =>
    instanceSnapshot(instanceId, {
      usageLimits: {
        checkedAt: resetAt(0),
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 100,
            resetsAt: resetAt(5),
          },
        ],
      },
    });
  const onPurpose = (instanceId: typeof FIRST) => [{ id: ACCOUNT_OPTION_ID, value: instanceId }];
  const runsOn = (thread: ThreadRef, ...instances: ReadonlyArray<typeof FIRST>) =>
    Story.projection(thread, (p) => {
      assert.deepEqual(instancesOf(p), instances);
      assert.equal(p.thread.providerInstanceId, instances.at(-1));
      assert.deepEqual(p.thread.modelSelection, { instanceId: instances.at(-1)!, model: MODEL });
    });
  const turn = (thread: ThreadRef, provider: Ops) => [
    ...Story.turnStarts(thread, undefined, { provider }),
    Story.emit(Provider.turnCompleted(thread)),
  ];

  it.effect("starts on the first account with room, keeps it, and moves only on purpose", () => {
    const { story, first, second, client, providersReport } = setup("account-group", {
      rollover: { enabled: false },
    });
    const t1 = Thread.ref("group");
    return story(
      providersReport(full(FIRST)),
      client(Thread.create(t1)),
      client(Thread.send(t1, "hello")),
      turn(t1, second),
      runsOn(t1, SECOND),

      // The first one has room again, and an old client still sends it. The thread stays.
      providersReport(instanceSnapshot(FIRST), full(SECOND)),
      client(Thread.send(t1, "again", { modelSelection: model })),
      turn(t1, second),
      runsOn(t1, SECOND, SECOND),

      client(
        Thread.send(t1, "over there", {
          modelSelection: { instanceId: SECOND, model: MODEL, options: onPurpose(FIRST) },
        }),
      ),
      unloads(t1, second),
      Story.call(first.resumeThread, { threadId: t1 }),
      Story.succeed(first.resumeThread),
      turn(t1, first),
      runsOn(t1, SECOND, SECOND, FIRST),
    );
  });

  it.effect("refuses a named account that cannot run it, before a thread is made", () => {
    const { story, first, client, providersReport } = setup("account-refused");
    const t1 = Thread.ref("refused-account");
    return story(
      providersReport(signedOut),
      client(Thread.create(t1, { modelSelection: { ...model, options: onPurpose(SECOND) } }), {
        refused: /"second" is signed out\. Sign in/,
      }),
      client(Thread.send(t1, "hello")),
      turn(t1, first),
      runsOn(t1, FIRST),
    );
  });

  it.effect("starts an empty thread of an agent on the account that the agent named", () => {
    const { story, second, client } = setup("account-agent");
    const t1 = Thread.ref("agent");
    return story(
      client(Thread.create(t1, { modelSelection: { ...model, instanceId: SECOND } }), {
        byAgent: true,
      }),
      client(Thread.send(t1, "hello")),
      turn(t1, second),
      runsOn(t1, SECOND),
    );
  });

  it.effect("waits on the account that a person named, and stores no trace of the option", () => {
    const { story, first, client, providersReport } = setup("account-named");
    const t1 = Thread.ref("named");
    return story(
      providersReport(full(FIRST)),
      client(Thread.create(t1)),
      client(Thread.send(t1, "hello", { modelSelection: { ...model, options: onPurpose(FIRST) } })),
      turn(t1, first),
      runsOn(t1, FIRST),
    );
  });
});
