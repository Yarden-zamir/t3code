import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  TERMINAL_THREAD_INSTANCE_ID,
  type TerminalAttention,
} from "@t3tools/contracts/forkTerminalThreads";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import { describe, expect, it } from "vite-plus/test";

import {
  forkEffectiveSnoozed,
  forkInboxReturnAt,
  forkThreadIsWorking,
  forkThreadWokeAt,
  selectTerminalThreadStates,
  terminalThreadState,
  terminalThreadRowStatus,
  terminalThreadStatusLabel,
  type TerminalThreadState,
} from "./forkTerminalThreads.ts";

const visited = "2026-10-23T10:00:00.000Z";
const before = "2026-10-23T09:00:00.000Z";
const after = "2026-10-23T11:00:00.000Z";

const bell: TerminalAttention = { kind: "bell", at: after };
const ended = (exitCode?: number | null, at = after): TerminalAttention => ({
  kind: "finished",
  at,
  ...(exitCode === undefined ? {} : { exitCode }),
});
// The program that rang the bell ended later, and its end replaced the bell.
const failedAfterBell: TerminalAttention = { ...ended(1), bellAt: after };
const seenBell: TerminalAttention = { ...failedAfterBell, bellAt: before };

describe("terminalThreadStatusLabel", () => {
  it.each<[string, Partial<TerminalThreadState>, string | null, (string | null)?]>([
    [
      "a failed session before a bell",
      { status: "error", attention: bell, failedAt: after },
      "Error",
    ],
    ["a failed session that was seen", { status: "error", failedAt: before }, null],
    ["a start before a bell", { status: "starting", attention: bell }, "Connecting"],
    ["a bell", { attention: bell }, "Awaiting Input"],
    ["a bell of a running program", { attention: bell, running: true }, "Awaiting Input"],
    ["a bell that was seen", { attention: { ...bell, at: before } }, null],
    ["a bell before a failed end", { attention: failedAfterBell }, "Awaiting Input"],
    ["the same while it runs", { attention: failedAfterBell, running: true }, "Awaiting Input"],
    ["a failed end after a bell that was seen", { attention: seenBell }, "Error"],
    ["the same while another runs", { attention: seenBell, running: true }, "Working"],
    ["a running program", { attention: ended(1), running: true }, "Working"],
    ["a failed end", { attention: ended(1) }, "Error"],
    ["a good end", { attention: ended(0) }, "Completed"],
    ["an end by a signal", { attention: ended(null) }, "Completed"],
    ["an end of an older server", { attention: ended() }, "Completed"],
    ["an end that was seen", { attention: ended(1, before) }, null],
    ["an end in a thread that nobody opened", { attention: ended(5, before) }, "Error", null],
  ])("shows %s", (_, state, label, visitedAt = visited) => {
    expect(
      terminalThreadStatusLabel(
        { status: "running", attention: null, running: false, failedAt: null, ...state },
        visitedAt,
      ),
    ).toBe(label);
  });

  it("dates a failed start by the last change of the terminal", () => {
    expect(
      terminalThreadState(summary("shell", { status: "error", updatedAt: after })),
    ).toMatchObject({ failedAt: after });
  });
});

describe("terminalThreadRowStatus", () => {
  it("fills in an idle row, and a bell also replaces a message run that works", () => {
    expect(terminalThreadRowStatus("ready", "Awaiting Input")).toBe("input");
    expect(terminalThreadRowStatus("working", "Awaiting Input")).toBe("input");
    expect(terminalThreadRowStatus("approval", "Awaiting Input")).toBe("approval");
    expect(terminalThreadRowStatus("waiting", "Error")).toBe("failed");
    expect(terminalThreadRowStatus("working", "Error")).toBe("working");
    expect(terminalThreadRowStatus("ready", "Completed")).toBe("ready");
    expect(terminalThreadRowStatus("ready", "Working")).toBe("working");
  });
});

const environmentId = EnvironmentId.make("environment-1");

function summary(threadId: string, overrides: Partial<TerminalSummary> = {}): TerminalSummary {
  return {
    threadId,
    terminalId: "term-1",
    cwd: "/repo",
    worktreePath: null,
    status: "running",
    pid: 1,
    exitCode: null,
    exitSignal: null,
    hasRunningSubprocess: false,
    label: "Terminal",
    updatedAt: before,
    ...overrides,
  };
}

function thread(id: string, kind: "terminal" | "agent" = "terminal") {
  return {
    id: ThreadId.make(id),
    environmentId,
    providerInstanceId:
      kind === "terminal" ? TERMINAL_THREAD_INSTANCE_ID : ProviderInstanceId.make("codex"),
    lastVisitedAt: visited,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: null,
    runtime: null,
    snoozedAt: visited,
    snoozedUntil: "2026-10-24T09:00:00.000Z",
  };
}

const withTerminal = (shell: ReturnType<typeof thread>, overrides: Partial<TerminalSummary>) => ({
  ...shell,
  terminal: terminalThreadState(summary(shell.id, overrides)),
});

describe("selectTerminalThreadStates", () => {
  it("reads only main terminals, and keeps unchanged states and sets as the same objects", () => {
    const first = selectTerminalThreadStates(
      [
        summary("shell", { hasRunningSubprocess: true }),
        summary("other"),
        summary("drawer", { terminalId: "term-2", hasRunningSubprocess: true }),
      ],
      new Map(),
    );
    expect([...first.keys()]).toEqual(["shell", "other"]);
    expect(first.get(ThreadId.make("shell"))?.running).toBe(true);

    // A new summary with the same state, as after an event of another terminal.
    const same = selectTerminalThreadStates(
      [summary("shell", { hasRunningSubprocess: true, updatedAt: after }), summary("other")],
      first,
    );
    expect(same).toBe(first);

    const changed = selectTerminalThreadStates(
      [summary("shell", { hasRunningSubprocess: false }), summary("other")],
      first,
    );
    expect(changed).not.toBe(first);
    expect(changed.get(ThreadId.make("other"))).toBe(first.get(ThreadId.make("other")));
  });
});

describe("forkThreadIsWorking", () => {
  it("puts a terminal thread on the Working shelf while a program runs, until a bell asks", () => {
    const working = (overrides: Partial<TerminalSummary>) =>
      forkThreadIsWorking(withTerminal(thread("shell"), overrides));
    expect(working({ hasRunningSubprocess: true })).toBe(true);
    expect(working({ hasRunningSubprocess: false })).toBe(false);
    expect(working({ hasRunningSubprocess: true, attention: { kind: "bell", at: after } })).toBe(
      false,
    );
  });
});

describe("forkInboxReturnAt", () => {
  it("returns a terminal thread to the top when it rings or its program ends", () => {
    const shell = withTerminal(thread("shell"), { attention: { kind: "finished", at: after } });
    const returnAt = forkInboxReturnAt(() => Date.parse(visited));
    expect(returnAt(shell)).toBe(Date.parse(after));
    // An agent thread carries no terminal state.
    const agent: ReturnType<typeof thread> & { readonly terminal?: TerminalThreadState } = thread(
      "agent",
      "agent",
    );
    expect(returnAt(agent)).toBe(Date.parse(visited));
    expect(forkInboxReturnAt(undefined)(agent)).toBeUndefined();
    // The folder sidebar sorts by send time and passes no tracker: only terminal attention counts.
    expect(forkInboxReturnAt(undefined)(shell)).toBe(Date.parse(after));
  });
});

describe("forkEffectiveSnoozed", () => {
  const snooze = (attention: TerminalAttention) => {
    const shell = withTerminal(thread("shell"), { attention });
    return {
      snoozed: forkEffectiveSnoozed(shell, { now: after }),
      wokeAt: forkThreadWokeAt(shell, { now: after }),
    };
  };

  it("wakes a terminal thread on a bell or an ended program after the snooze only", () => {
    for (const attention of [bell, ended(2), ended(0)]) {
      expect(snooze(attention)).toEqual({ snoozed: false, wokeAt: after });
      expect(snooze({ ...attention, at: before })).toEqual({ snoozed: true, wokeAt: null });
    }
  });
});
