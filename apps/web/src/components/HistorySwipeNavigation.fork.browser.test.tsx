import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { HistorySwipeNavigation } from "./HistorySwipeNavigation";
import { sidebarPager } from "./sidebar/swipePager";

let clock = 0;
const swipe = (element: Element, ...deltas: number[]) => {
  for (const deltaX of deltas) {
    const event = new WheelEvent("wheel", { deltaX, bubbles: true, cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: (clock += 16) });
    element.dispatchEvent(event);
  }
};

async function setup(pages: number, hasTabs: boolean) {
  // The pager takes a sooner swipe for the momentum of the one in the test before.
  clock += 1000;
  sidebarPager.startSwipe();
  const stack = new AsyncDisposableStack();
  stack.use(vi.spyOn(performance, "now").mockImplementation(() => clock));
  stack.use(vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel"));
  const back = stack.use(
    vi
      .spyOn(window.navigation, "back")
      .mockImplementation(() => ({ committed: Promise.reject(new Error("not a real move")) })),
  );
  const start = location.href;
  history.pushState({}, "", "#thread");
  stack.defer(() => history.replaceState({}, "", start));
  const screen = stack.use(await render(<HistorySwipeNavigation />));
  const chat = screen.container.appendChild(document.createElement("p"));
  const sidebar = screen.container.appendChild(document.createElement("div"));
  sidebar.innerHTML = "<div><p>Card</p></div>";
  const stop = sidebarPager.listen(sidebar);
  const page = { index: pages - 1, count: pages, order: "", hasTabs, onSelect: () => {} };
  sidebarPager.attachPages(sidebar.querySelector("div"), page);
  stack.defer(() => {
    sidebarPager.attachPages(null, { ...page, count: 0 });
    stop();
  });
  return {
    back,
    chat,
    card: sidebar.querySelector("p")!,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

// The empty event ends the swipe, which then goes back at once. The arrow has the same condition.
it.each([
  { name: "a swipe that turns the pages of the sidebar does not go back", pages: 3, moves: 0 },
  { name: "a swipe over the only tab does not go back", pages: 1, moves: 0 },
  { name: "a swipe over a sidebar without tabs goes back", pages: 1, hasTabs: false, moves: 1 },
])("$name", async ({ pages, hasTabs = true, moves }) => {
  await using app = await setup(pages, hasTabs);
  swipe(app.card, -60, -80, -70, 0);
  expect(app.back).toHaveBeenCalledTimes(moves);
  expect(sidebarPager.index()).toBe(Math.max(0, pages - 2));
});

it("a swipe from the chat into the sidebar only changes the tab", async () => {
  await using app = await setup(3, true);
  swipe(app.chat, -60, -80);
  swipe(app.card, -70, 0);
  expect(app.back).not.toHaveBeenCalled();
  expect(sidebarPager.index()).toBe(1);
});

it("a swipe over the chat still goes back", async () => {
  await using app = await setup(3, true);
  swipe(app.chat, -60, -80, -70, 0);
  expect(app.back).toHaveBeenCalledOnce();
  expect(sidebarPager.index()).toBe(2);
});

it("the momentum of a swipe that went back does not change the tab, and the next swipe does", async () => {
  await using app = await setup(3, true);
  let begin = () => {};
  window.desktopBridge = {
    getWindowZoomFactor: () => 1,
    onTrackpadScrollBegin: (listener: () => void) => {
      begin = listener;
      return () => {};
    },
    onTrackpadScrollEnd: () => () => {},
  } as unknown as DesktopBridge;
  using _bridge = { [Symbol.dispose]: () => void delete window.desktopBridge };
  await using _screen = await render(<HistorySwipeNavigation />);
  swipe(app.chat, -60, -100, -80, -64, -51, -41, -33);
  expect(app.back).toHaveBeenCalled();
  swipe(app.card, -40, -36, -33, -30);
  expect(sidebarPager.index()).toBe(2);
  begin();
  swipe(app.card, -40, -36);
  expect(sidebarPager.index()).toBe(1);
});

it("a swipe long after going back changes the tab, and a vertical scroll is never held", async () => {
  await using app = await setup(3, true);
  swipe(app.chat, -60, -80, -70, 0);
  expect(app.back).toHaveBeenCalledOnce();
  const scroll = new WheelEvent("wheel", { deltaY: 30, bubbles: true, cancelable: true });
  Object.defineProperty(scroll, "timeStamp", { value: (clock += 16) });
  app.card.dispatchEvent(scroll);
  expect(scroll.defaultPrevented).toBe(false);
  clock += 5000;
  swipe(app.card, -60);
  expect(sidebarPager.index()).toBe(1);
});
