import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { HistorySwipeNavigation } from "./HistorySwipeNavigation";
import { sidebarPager } from "./sidebar/swipePager";

it.each([
  { name: "a swipe that turns the pages of the sidebar does not go back", pages: 3, moves: 0 },
  { name: "a swipe over a sidebar with one page goes back", pages: 1, moves: 1 },
])("$name", async ({ pages, moves }) => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  using back = vi.spyOn(window.navigation, "back").mockReturnValue({});
  const start = location.href;
  history.pushState({}, "", "#thread");
  onTestFinished(() => history.replaceState({}, "", start));
  await using screen = await render(<HistorySwipeNavigation />);
  const sidebar = screen.container.appendChild(document.createElement("div"));
  sidebar.innerHTML = "<div><p>Card</p></div>";
  const stop = sidebarPager.listen(sidebar);
  const page = { index: pages - 1, count: pages, order: "", onSelect: () => {} };
  sidebarPager.attachPages(sidebar.querySelector("div"), page);
  onTestFinished(() => {
    sidebarPager.attachPages(null, { ...page, count: 0 });
    stop();
  });

  // The empty event ends the swipe, which then goes back at once. The arrow has the same condition.
  for (const deltaX of [-60, -80, -70, 0]) {
    const event = new WheelEvent("wheel", { deltaX, bubbles: true, cancelable: true });
    sidebar.querySelector("p")!.dispatchEvent(event);
  }
  expect(back).toHaveBeenCalledTimes(moves);
  expect(sidebarPager.index()).toBe(Math.max(0, pages - 2));
});
