import { useRef } from "react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { useQueueGlide } from "./useQueueGlide";

function List({ order }: { readonly order: ReadonlyArray<number> }) {
  const list = useRef<HTMLElement>(null);
  useQueueGlide(list);
  return (
    <section ref={list} style={{ position: "relative", height: 400, overflowY: "auto" }}>
      {order.map((id) => (
        <div key={id} data-queue-item={id} style={{ height: 40 }} />
      ))}
    </section>
  );
}

// Each animation of a card costs the same, also far outside the list.
it("moves only the cards that show, in a list of 500", async () => {
  const order = Array.from({ length: 500 }, (_, id) => id);
  await using screen = await render(<List order={order} />);
  await screen.rerender(<List order={[499, ...order.slice(0, -1)]} />);
  const moving = document.getAnimations().map((animation) => {
    const { target } = animation.effect as KeyframeEffect;
    return Number((target as HTMLElement).dataset.queueItem);
  });
  expect(moving).toEqual(expect.arrayContaining([499, 0, 1, 8]));
  expect(moving.length).toBeLessThan(20);
});
