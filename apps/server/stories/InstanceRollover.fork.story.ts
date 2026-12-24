import { assert, describe, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";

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

/** `instanceId` reports a used-up window that resets `hours` after the story began. */
const fullFor = (instanceId: typeof FIRST, hours: number) =>
  instanceSnapshot(instanceId, {
    usageLimits: {
      checkedAt: "1970-01-01T00:00:00.000Z",
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 100,
          resetsAt: `1970-01-01T0${hours}:00:00.000Z`,
        },
      ],
    },
  });
const signedOut = instanceSnapshot(SECOND, { auth: { status: "unauthenticated" } });

const resetAt = (hours: number) => `1970-01-01T0${hours}:00:00.000Z`;
const limitRecovery =
  (choice: { readonly autoResume?: boolean; readonly snooze?: boolean }, hours = 1): ThreadAction =>
  (thread) => ({
    type: "thread.metadata.update",
    limitRecovery: { runId: latestRunId(thread), resetAt: resetAt(hours), ...choice },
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

  it.effect("resumes the present instance at its reset when it has room first", () => {
    const { story, first, sweep, providersReport } = setup("rollover-present");
    const t1 = Thread.ref("present");
    return story(
      providersReport(fullFor(SECOND, 9)),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.advance("1 hour"),
      sweep,
      resumesOn(t1, first),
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

  const personActions: ReadonlyArray<readonly [string, PersonAction]> = [
    ["stops it", () => ({ type: "thread.stop" })],
    ["archives it", () => ({ type: "thread.archive" })],
    ["settles it", () => ({ type: "thread.settle" })],
    ["snoozes it", () => ({ type: "thread.snooze", snoozedUntil: resetAt(9) })],
    ["cancels auto-resume", limitRecovery({ autoResume: false })],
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

  it.effect("leaves nothing behind when the setting goes off", () => {
    const { story, sweep, providersReport, setRollover } = setup("rollover-switched-off");
    const t1 = Thread.ref("switched-off");
    return story(
      providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.projection(t1, (p) => assert.isNull(p.thread.limitRecovery ?? null)),
      setRollover({ enabled: false }),
      sweep,
      Story.advance("2 hours"),
      sweep,
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect(
    "does not resume the present instance after a person picked another model there",
    () => {
      const { story, sweep, person, providersReport } = setup("rollover-other-model");
      const t1 = Thread.ref("other-model");
      return story(
        providersReport(signedOut),
        Story.runningTurn(t1, "long work"),
        limited(t1, HOUR_MS),
        sweep,
        person(t1, "picks another model", () => ({
          type: "thread.model-selection.set",
          modelSelection: { ...model, model: "other" },
        })),
        Story.advance("2 hours"),
        sweep,
        Story.runs(t1, ["failed"]),
      );
    },
  );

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

  it.effect("a person's snooze holds the switch until its end, and upstream's does not", () => {
    const { story, second, sweep, person } = setup("rollover-snooze", { snooze: true });
    const t1 = Thread.ref("snooze");
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      person(t1, "snoozes for half an hour", () => ({
        type: "thread.snooze",
        snoozedUntil: "1970-01-01T00:30:00.000Z",
      })),
      sweep,
      Story.runs(t1, ["failed"]),
      Story.advance("30 minutes"),
      sweep,
      resumesOn(t1, second),
    );
  });

  it.effect("does not continue a thread whose auto-resume a person cancelled in its snooze", () => {
    const { story, sweep, person, providersReport } = setup("rollover-cancel");
    const t1 = Thread.ref("cancel");
    return story(
      providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      person(t1, "snoozes until the reset", limitRecovery({ autoResume: true, snooze: true })),
      person(t1, "cancels auto-resume", limitRecovery({ autoResume: false })),
      providersReport(instanceSnapshot(SECOND)),
      sweep,
      Story.advance("2 hours"),
      sweep,
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect("a person can cancel the retry of a limit that named no reset time", () => {
    const { story, sweep, person, providersReport } = setup("rollover-cancel-unknown");
    const t1 = Thread.ref("cancel-unknown");
    return story(
      providersReport(signedOut),
      Story.runningTurn(t1, "long work"),
      limited(t1),
      sweep,
      person(t1, "cancels the retry", limitRecovery({ autoResume: false }, 5)),
      Story.advance("6 hours"),
      sweep,
      Story.runs(t1, ["failed"]),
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

  it.effect("a reset time in the past counts as no reset time", () => {
    const { story, first, second, sweep } = setup("rollover-past-reset");
    const t1 = Thread.ref("past-reset");
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1, -1000),
      sweep,
      unloads(t1, first),
      resumesOn(t1, second),
    );
  });

  it.effect("a continuation that a crash cancelled goes on after the reset too", () => {
    const { story, first, sweep } = setup("rollover-crash");
    const t1 = Thread.ref("crash");
    return story(
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.call(first.unloadThread, { threadId: t1 }),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.runs(t1, ["failed", "cancelled"]),
      Story.advance("2 hours"),
      sweep,
      resumesOn(t1, first),
      Story.runs(t1, ["failed", "cancelled", "running"]),
    );
  });

  it.effect("waits on the present instance while its usage report still says full", () => {
    const { story, second, sweep, providersReport } = setup("rollover-report");
    const t1 = Thread.ref("report");
    return story(
      providersReport(fullFor(FIRST, 6), fullFor(SECOND, 2)),
      Story.runningTurn(t1, "long work"),
      limited(t1, HOUR_MS),
      sweep,
      Story.advance("1 hour"),
      sweep,
      Story.runs(t1, ["failed"]),
      Story.advance("1 hour"),
      sweep,
      resumesOn(t1, second),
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

    it.effect("the parent hears one result when the child resumes at its reset", () => {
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
        resumesOn(child, second),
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
        ({ person, child }) => [person(child, "cancels", limitRecovery({ autoResume: false }))],
      ],
      ["a person settles the child", ({ child }) => [Story.when(Thread.settle(child))]],
      ["a person deletes the child", ({ child }) => [Story.when(Thread.delete(child))]],
    ];
    it.effect.each(
      releases.flatMap(([label, steps]) => [
        [label, "before the first sweep", steps, false] as const,
        [label, "while the child waits", steps, true] as const,
      ]),
    )("the parent hears one failure when %s, %s", ([label, when, steps, swept]) => {
      const kit = delegated(`rollover-release-${label}-${when}`.replaceAll(" ", "-"));
      const { story, sweep, parent, child, waits, childLimited, providersReport } = kit;
      return story(
        // Signed out, the second one cannot take over, but the first one has room at its reset.
        providersReport(signedOut),
        childLimited,
        swept ? sweep : [],
        waits,
        ...steps(kit),
        sweep,
        Story.turnStarts(parent),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, "failed");
          assert.lengthOf(
            p.messages.filter((message) => message.delegatedCompletion !== undefined),
            1,
          );
        }),
        Story.emit(Provider.turnCompleted(parent)),
        Story.advance("2 hours"),
        sweep,
        label.includes("deletes") ? [] : Story.runs(child, ["failed"]),
      );
    });
  });
});
