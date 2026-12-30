import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useWhileShown } from "./useWhileShown";

type Read = () => ReadonlyArray<string> | null;

function Group(props: {
  readonly members: ReadonlyArray<string>;
  readonly onPick: (read: Read) => void;
}) {
  const read = useWhileShown(props.members);
  return (
    <button type="button" onClick={() => props.onPick(read)}>
      Pick
    </button>
  );
}

// A search replaces the list while the folder of a skill is still being read.
it("knows the members while the list shows, and nobody once it is gone", async () => {
  const onPick = vi.fn<(read: Read) => void>();
  await using screen = await render(<Group members={["a", "b"]} onPick={onPick} />);
  await screen.getByRole("button").click();
  const read = onPick.mock.calls[0]![0];
  expect(read()).toEqual(["a", "b"]);
  await screen.rerender(<Group members={["a"]} onPick={onPick} />);
  expect(read()).toEqual(["a"]);
  await screen.rerender(<p>Search</p>);
  expect(read()).toBeNull();
});
