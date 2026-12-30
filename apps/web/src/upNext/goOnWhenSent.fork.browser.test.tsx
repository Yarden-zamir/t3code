import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";

import { ToastProvider } from "../components/ui/toast";
import { render } from "../../test/render";
import { answerOnward, goOnWithAnswer, isAnswerUnderway, leave } from "./goOnWhenSent";
import { tellIfLeft } from "./tellIfLeft";
import {
  goOnAfterSend,
  publishUpNext,
  type UpNextSnapshot,
  useUpNextStore,
  worksInThread,
} from "./upNextStore";

class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}

const environmentId = EnvironmentId.make("env");
const ref = (id: string) => ({ environmentId, threadId: ThreadId.make(id) });

/** The open thread, and one more that waits. Opening a thread shows it, as the route does. */
function list(
  routeKey: string,
  { waits = ["env:next"], route = null as string | null, elsewhere = false } = {},
) {
  const opened: string[] = [];
  const show = (key: string) =>
    publishUpNext({
      entries: waits
        .filter((entry) => entry !== key)
        .map((entry) => ({ key: entry, tabId: "other", elsewhere })),
      waiting: waits,
      tabs: elsewhere ? "one" : "first",
      routeKey: key,
      route: key === route ? route : null,
      open: { key, thread: { runtime: null }, event: "ended:1", waitsFor: null },
      isKnown: true,
      threads: new Map(
        ["env:open", ...waits].map((id) => [
          id,
          { ...ref(id.slice(4)), id: id.slice(4), title: id },
        ]),
      ),
      isListed: () => true,
      isInOpenTab: () => true,
      canQueue: () => false,
      pinned: new Set(),
      groupOf: () => "",
      rules: "",
      navigate: ({ threadId }: { threadId: string }) => {
        opened.push(threadId);
        show(`env:${threadId}`);
      },
    } as unknown as UpNextSnapshot);
  show(routeKey);
  return {
    opened,
    [Symbol.dispose]: () => useUpNextStore.setState({ snapshot: null, passingDraft: null }),
  };
}

const plan = (goOn = goOnAfterSend("env:open")) =>
  leave(
    "next",
    () => true,
    goOn,
    () => {},
  );

it.effect("goes on as the message leaves, once, while the server has not answered", () =>
  Effect.gen(function* () {
    using queue = list("env:open");
    const answer = yield* Deferred.make<void>();
    const onSent = plan();
    const send = yield* Effect.sync(onSent).pipe(
      Effect.andThen(Deferred.await(answer)),
      Effect.forkChild({ startImmediately: true }),
    );
    expect(queue.opened).toEqual(["next"]);
    onSent();
    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(send);
    expect(queue.opened).toEqual(["next"]);
  }),
);

it("stays when the message did not leave, or its thread is not in view", () => {
  using queue = list("env:open");
  plan();
  leave(
    "next",
    () => false,
    null,
    () => {},
  )();
  leave(
    "foreground",
    () => true,
    null,
    () => {},
  )();
  expect(queue.opened).toEqual([]);
});

it("goes on from a new thread, and never for a thread in its own window", () => {
  {
    using queue = list("draft", { route: "draft" });
    plan(null)();
    expect(queue.opened).toEqual(["next"]);
  }
  // The main window shows a draft while a popped-out thread sends.
  using queue = list("draft", { route: "draft" });
  plan(goOnAfterSend("env:popped-out"))();
  expect(queue.opened).toEqual([]);
});

it("does not go on later from a thread that it stayed in", () => {
  using queue = list("env:open", { waits: [] });
  const goOn = goOnAfterSend("env:open");
  plan(goOn)();
  // Another thread begins to wait before the server answers, and the caller asks again.
  using later = list("env:open");
  goOn?.();
  expect([...queue.opened, ...later.opened]).toEqual([]);
});

it.effect("tells about a failed send only when the user left its thread for it", () =>
  Effect.gen(function* () {
    const screen = yield* Effect.promise(() => render(<ToastProvider>chat</ToastProvider>));
    using _queue = list("env:open");
    const fail = (onSent?: () => void) =>
      tellIfLeft(
        { environmentId, input: { ...ref("open"), ...(onSent && { onSent }) } },
        Effect.fail(new Refused({ message: "The machine said no." })),
      ).pipe(Effect.exit);
    // Another command of the thread fails, and a message that stayed.
    yield* fail();
    yield* fail(
      leave(
        "foreground",
        () => true,
        null,
        () => {},
      ),
    );
    const onSent = leave(
      "next",
      () => true,
      () => {},
      () => {},
    );
    onSent();
    useUpNextStore.setState(({ snapshot }) => ({
      snapshot: { ...snapshot!, routeKey: "env:next" },
    }));
    yield* fail(onSent);
    yield* Effect.promise(() =>
      expect.element(screen.getByText("env:open: The machine said no.")).toBeVisible(),
    );
    expect(screen.getByText("Message not sent").all()).toHaveLength(1);
    yield* Effect.promise(() => screen.unmount());
  }),
);

it("goes on with an answer that a picked option already sends, and sends it once", () => {
  using queue = list("env:open");
  const request = RuntimeRequestId.make("request");
  expect(isAnswerUnderway(ref("open"), request)).toBe(false);
  const picked = answerOnward(ref("open"), request, undefined);
  // The key comes while the files of the answer still load, so it waits for them.
  expect(isAnswerUnderway(ref("open"), request)).toBe(true);
  goOnWithAnswer(ref("open"), request);
  expect(queue.opened).toEqual([]);
  // The view of the thread was closed and opened again, and answers once more.
  expect([picked, answerOnward(ref("open"), request, "next")].map((it) => it.isUnderway)).toEqual([
    false,
    true,
  ]);
  picked.sent();
  expect(queue.opened).toEqual(["next"]);
  picked.end();
});

it("confirms the way out of the tab while the answer is still on its way", () => {
  using queue = list("env:open", { elsewhere: true });
  const request = RuntimeRequestId.make("border");
  const answer = answerOnward(ref("open"), request, "next");
  answer.sent();
  expect(queue.opened).toEqual([]);
  // A second press counts only after a pause, so the stop is older here.
  useUpNextStore.setState(({ stop }) => ({ stop: stop && { ...stop, at: stop.at - 1_000 } }));
  goOnWithAnswer(ref("open"), request);
  expect(queue.opened).toEqual(["next"]);
  answer.end();
});

it("never moves the main window with an answer of a side chat or a popped-out thread", () => {
  using queue = list("env:open");
  const request = RuntimeRequestId.make("side");
  const answer = answerOnward(ref("side"), request, "next");
  answer.sent();
  goOnWithAnswer(ref("side"), request);
  expect(queue.opened).toEqual([]);
  answer.end();
});

it("counts work in the thread, not in a menu, a side chat or a shortcut that opens something", () => {
  const root = document.createElement("div");
  using _queue = list("env:draft");
  using _cleanup = { [Symbol.dispose]: () => root.remove() };
  root.innerHTML = `
    <div data-chat-column><button id="menu" data-chat-header></button><p id="reply"></p>
      <div id="composer" data-testid="composer-editor"></div>
      <div data-up-next-line><button id="line"></button></div></div>
    <div data-side-chat-pane><div data-chat-column><p id="side"></p></div></div>
    <input id="palette" />`;
  document.body.append(root);
  const counts = (id: string, event: KeyboardEvent | PointerEvent) => {
    let counted = false;
    const listen = (seen: Event) => (counted = worksInThread(seen as KeyboardEvent));
    window.addEventListener(event.type, listen, { once: true, capture: true });
    root.querySelector(`#${id}`)!.dispatchEvent(event);
    return counted;
  };
  const key = (name: string, more: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", { key: name, bubbles: true, ...more });
  const click = () => new PointerEvent("pointerdown", { bubbles: true });
  expect(counts("composer", key("a"))).toBe(true);
  expect(counts("composer", key("v", { metaKey: true }))).toBe(true);
  expect(counts("reply", click())).toBe(true);
  expect(counts("composer", key("k", { metaKey: true }))).toBe(false);
  expect(counts("composer", key("Escape"))).toBe(false);
  for (const id of ["palette", "side"]) expect(counts(id, key("a"))).toBe(false);
  for (const id of ["menu", "line", "side"]) expect(counts(id, click())).toBe(false);
});
