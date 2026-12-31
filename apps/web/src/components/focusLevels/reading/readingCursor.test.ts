import { describe, expect, it } from "vite-plus/test";

import {
  extendSelection,
  findMark,
  isWholeSelection,
  markPoint,
  moveMessage,
  moveSelection,
  narrowSelection,
  nearestMessage,
  nextThing,
  onlyThing,
  pieceAt,
  type ReadingBlock,
  type ReadingChat,
  type ReadingMessage,
  type ReadingSelection,
  type ReadingSize,
  type ReadingStep,
  type ReadingThing,
  scrollThrough,
  scrollToShow,
  selectAround,
  selectionEnds,
  selectionFrom,
  selectPiece,
  snapSelection,
  thingsIn,
  widenSelection,
} from "./readingCursor.ts";

/** Blocks by their text. `[label]` is a link, `{label}` a button at the end of the message. */
function message(...parts: ReadonlyArray<string | readonly [ReadingBlock["kind"], string]>) {
  let text = "";
  const blocks: ReadingBlock[] = [];
  const things: ReadingThing[] = [];
  let actions = 0;
  for (const part of parts) {
    const [kind, raw] = typeof part === "string" ? (["text", part] as const) : part;
    if (raw === "{action}") {
      actions += 1;
      continue;
    }
    if (text !== "") text += "\n";
    const start = text.length;
    for (const piece of raw.split(/(\[[^\]]+\])/)) {
      const link = piece.startsWith("[") ? piece.slice(1, -1) : null;
      if (link !== null) {
        things.push({ kind: "link", start: text.length, end: text.length + link.length });
      }
      text += link ?? piece;
    }
    if (kind === "whole") things.push({ kind: "page", start, end: text.length });
    blocks.push({ kind, start, end: text.length });
  }
  for (let count = 0; count < actions; count += 1) {
    things.push({ kind: "button", start: text.length, end: text.length });
  }
  return { text, blocks, things } satisfies ReadingMessage;
}

function chatOf(messages: Record<string, ReadingMessage | null>): ReadingChat {
  return { ids: Object.keys(messages), read: (id) => messages[id] ?? null };
}

const chat = chatOf({
  question: message("How does it work?"),
  answer: message(
    "It reads the file. Then it writes it.",
    "First item",
    "Nested item",
    ["lines", "const a = 1;\n\nreturn a;"],
    ["cells", "Name\tSize"],
  ),
  thanks: message("Thank you"),
});

function select(id: string, size: ReadingSize, part: string): ReadingSelection {
  const at = chat.read(id)!.text.indexOf(part);
  return selectPiece(id, size, pieceAt(chat.read(id)!, size, at)!);
}

/** The selected text, with `|` between messages and `<` in front when the head is at the start. */
function shown(selection: ReadingSelection, of: ReadingChat = chat): string {
  const [first, last] = selectionEnds(of, selection);
  const ids = of.ids.slice(of.ids.indexOf(first.id), of.ids.indexOf(last.id) + 1);
  const text = ids
    .map((id) => {
      const { text: full } = of.read(id)!;
      return full.slice(
        id === first.id ? first.offset : 0,
        id === last.id ? last.offset : undefined,
      );
    })
    .join("|");
  return first === selection.head ? `<${text}` : text;
}

function at<T>(step: ReadingStep<T>): T {
  if (!step || !("at" in step)) throw new Error(`No step: ${JSON.stringify(step)}`);
  return step.at;
}

describe("moving", () => {
  it.each<[ReadingSize, ReadonlyArray<string>]>([
    ["message", ["How does it work?", chat.read("answer")!.text, "Thank you"]],
    [
      "block",
      [
        "How does it work?",
        "It reads the file. Then it writes it.",
        "First item",
        "Nested item",
        "const a = 1;\n\nreturn a;",
        "Name\tSize",
        "Thank you",
      ],
    ],
    [
      "sentence",
      [
        "How does it work?",
        "It reads the file.",
        "Then it writes it.",
        "First item",
        "Nested item",
        "const a = 1;",
        "return a;",
        "Name",
        "Size",
        "Thank you",
      ],
    ],
  ])("visits every %s in reading order, and back", (size, expected) => {
    let selection = select("question", size, "How");
    const down = [shown(selection)];
    for (
      let step = moveSelection(chat, selection, 1);
      step;
      step = moveSelection(chat, selection, 1)
    ) {
      selection = at(step);
      down.push(shown(selection));
    }
    expect(down).toEqual(expected);
    const up = [shown(selection)];
    for (
      let step = moveSelection(chat, selection, -1);
      step;
      step = moveSelection(chat, selection, -1)
    ) {
      selection = at(step);
      up.push(shown(selection));
    }
    expect(up).toEqual(expected.toReversed());
  });

  it("moves by word past punctuation and into the next block", () => {
    let selection = select("answer", "word", "writes");
    const seen: string[] = [];
    for (let count = 0; count < 3; count += 1) {
      selection = at(moveSelection(chat, selection, 1));
      seen.push(shown(selection));
    }
    expect(seen).toEqual(["it", "First", "item"]);
  });

  it("goes on from the end that moved", () => {
    const down = at(extendSelection(chat, select("answer", "block", "First"), 1));
    expect(shown(at(moveSelection(chat, down, 1)))).toBe("const a = 1;\n\nreturn a;");
    const up = at(extendSelection(chat, select("answer", "block", "Nested"), -1));
    expect(shown(at(moveSelection(chat, up, -1)))).toBe("It reads the file. Then it writes it.");
  });

  it("jumps over what is not a message, without mounting it, and keeps the size", () => {
    const jump = (from: ReadingSelection, direction: 1 | -1) =>
      moveMessage(chat, from, direction, (id) => id !== "thanks");
    expect(shown(at(jump(select("thanks", "sentence", "Thank"), -1)))).toBe("It reads the file.");
    expect(jump(select("thanks", "block", "Thank"), 1)).toBeNull();
    const tools = chatOf({ a: message("One"), tool: null, b: message("Two") });
    const from = selectPiece("a", "block", { start: 0, end: 3 });
    expect(at(moveMessage(tools, from, 1, (id) => id !== "tool")).head.id).toBe("b");
  });

  it("names a message that is not mounted, and skips one without text", () => {
    const holes = chatOf({ a: message("One"), empty: message(), b: null });
    const from = selectPiece("a", "block", { start: 0, end: 3 });
    expect(moveSelection(holes, from, 1)).toEqual({ missing: "b" });
  });
});

describe("extending", () => {
  function press(from: ReadingSelection, keys: string, unit?: ReadingSize) {
    let selection = from;
    return [...keys].map((key) => {
      selection = at(extendSelection(chat, selection, key === "v" ? 1 : -1, unit));
      return shown(selection);
    });
  }

  it("crosses list items and messages, comes back, and turns around at its start", () => {
    expect(press(select("answer", "block", "First"), "vv^^^v^^")).toEqual([
      "First item\nNested item",
      "First item\nNested item\nconst a = 1;\n\nreturn a;",
      "First item\nNested item",
      "First item",
      "<It reads the file. Then it writes it.\nFirst item",
      "First item",
      "<It reads the file. Then it writes it.\nFirst item",
      "<How does it work?|It reads the file. Then it writes it.\nFirst item",
    ]);
    expect(press(select("answer", "block", "Name"), "v")).toEqual(["Name\tSize|Thank you"]);
  });

  it("moves the end by words at any size", () => {
    expect(press(select("answer", "block", "First"), "v^^^v", "word")).toEqual([
      "First item\nNested",
      "First item",
      "First",
      "<it.\nFirst",
      "First",
    ]);
  });

  it("takes back a word together with the full stop after it", () => {
    expect(press(select("answer", "block", "It reads"), "^^", "word")).toEqual([
      "It reads the file. Then it writes",
      "It reads the file. Then it",
    ]);
  });

  it("completes the block at a selection that stops inside it", () => {
    const { text } = chat.read("answer")!;
    const from = text.indexOf("reads");
    const mouse = selectionFrom(
      chat,
      { id: "answer", offset: from },
      { id: "answer", offset: from + 9 },
    )!;
    expect(shown(at(extendSelection(chat, mouse, 1, "block")))).toBe(
      "reads the file. Then it writes it.",
    );
  });

  it("stops at the ends of the chat", () => {
    expect(extendSelection(chat, select("thanks", "block", "Thank"), 1)).toBeNull();
    expect(extendSelection(chat, select("question", "block", "How"), -1)).toBeNull();
  });
});

describe("sizes", () => {
  it("widens to the message, and narrows back to where it came from", () => {
    const word = select("answer", "word", "writes");
    const sentence = widenSelection(chat, word)!;
    const block = widenSelection(chat, sentence)!;
    const whole = widenSelection(chat, block)!;
    expect([sentence, block, whole].map((selection) => shown(selection))).toEqual([
      "Then it writes it.",
      "It reads the file. Then it writes it.",
      chat.read("answer")!.text,
    ]);
    expect(widenSelection(chat, whole)).toBeNull();
    const back = narrowSelection(chat, whole)!;
    expect(shown(back)).toBe("It reads the file. Then it writes it.");
    expect(shown(narrowSelection(chat, back)!)).toBe("Then it writes it.");
  });

  it("skips a size that looks the same, but keeps the message its own step", () => {
    expect(widenSelection(chat, select("thanks", "sentence", "Thank"))!.size).toBe("message");
    expect(narrowSelection(chat, select("thanks", "block", "Thank"))!.size).toBe("word");
    expect(narrowSelection(chat, select("thanks", "message", "Thank"))!.size).toBe("block");
  });

  it("finds nothing smaller in a block that is one thing", () => {
    const page = chatOf({ a: message(["whole", "\uFFFC"]) });
    expect(narrowSelection(page, selectPiece("a", "block", { start: 0, end: 1 }))).toBeNull();
  });

  it("reads the size of a mouse selection", () => {
    const size = (from: string, to: string) => {
      const { text } = chat.read("answer")!;
      return selectionFrom(
        chat,
        { id: "answer", offset: text.indexOf(from) },
        { id: "answer", offset: text.indexOf(to) + to.length },
      )!.size;
    };
    expect(size("writes", "writes")).toBe("word");
    expect(size("it writes", "writes")).toBe("sentence");
    expect(size("First", "Nested")).toBe("block");
    expect(size("It reads", "Size")).toBe("message");
  });
});

describe("finding the place again", () => {
  const before = message("Alpha beta.", "Gamma delta");
  const mark = (part: string) => markPoint(before, { id: "a", offset: before.text.indexOf(part) });

  it.each([
    ["the same text", before, "Gamma"],
    ["text added after", message("Alpha beta.", "Gamma delta epsilon"), "Gamma"],
    ["markup that closed before it", message("Al*pha beta.", "Gamma delta"), "Gamma"],
    ["a new block before it", message("New.", "Alpha beta.", "Gamma delta"), "Gamma"],
  ])("with %s", (_, now, part) => {
    expect(findMark(now, mark(part))).toBe(now.text.indexOf(part));
  });

  it("prefers the nearest of equal texts, and stays inside a shorter text", () => {
    const repeated = message("Same line", "Same line", "Same line");
    const second = markPoint(repeated, { id: "a", offset: 10 });
    expect(findMark(message("Same line", "Same line", "Same line", "more"), second)).toBe(10);
    expect(findMark(message("Hi"), mark("delta"))).toBe(2);
  });

  it("grows a selected block with its text, but not a part of one", () => {
    const grown = chatOf({ a: message("Alpha beta.", "Gamma delta epsilon") });
    const whole = selectPiece("a", "block", { start: 12, end: 23 });
    expect(isWholeSelection(chatOf({ a: before }), whole)).toBe(true);
    expect(shown(snapSelection(grown, whole)!, grown)).toBe("Gamma delta epsilon");
    const part = { ...whole, head: { id: "a", offset: 17 } };
    expect(isWholeSelection(chatOf({ a: before }), part)).toBe(false);
  });

  it("goes to the next message when its own folded away", () => {
    expect(nearestMessage(["a", "b", "c"], ["a", "c"], "b")).toBe("c");
    expect(nearestMessage(["a", "b"], ["a"], "b")).toBe("a");
    expect(nearestMessage(["a"], ["x"], "a")).toBeNull();
  });
});

describe("things to use", () => {
  const things = chatOf({
    a: message("See [docs] and [code].", "Plain", "[only link].", "{action}"),
    b: message("No links"),
    c: message(["whole", "\uFFFC"], "Text"),
  });
  const block = (id: string, part: string) => {
    const read = things.read(id)!;
    return selectPiece(id, "block", pieceAt(read, "block", read.text.indexOf(part))!);
  };

  it("starts in the selection and goes on through the chat, both ways", () => {
    const first = at(nextThing(things, block("a", "See"), null, 1));
    const order = [first];
    for (let step = nextThing(things, block("a", "See"), first, 1); step;) {
      order.push(at(step));
      step = nextThing(things, block("a", "See"), order.at(-1)!, 1);
    }
    expect(order.map(({ id, index }) => `${id}${index}`)).toEqual(["a0", "a1", "a2", "a3", "c0"]);
    expect(nextThing(things, block("a", "See"), first, -1)).toBeNull();
    expect(at(nextThing(things, block("a", "Plain"), null, 1))).toEqual({ id: "a", index: 2 });
    expect(at(nextThing(things, block("a", "Plain"), null, -1))).toEqual({ id: "a", index: 1 });
    expect(at(nextThing(things, block("c", "Text"), null, -1))).toEqual({ id: "c", index: 0 });
  });

  it("numbers what is in the selection, with the actions of a message at its last block", () => {
    expect(thingsIn(things, block("a", "See"))).toHaveLength(2);
    expect(thingsIn(things, block("a", "Plain"))).toHaveLength(0);
    expect(thingsIn(things, block("a", "only"))).toHaveLength(2);
    const word = selectPiece("a", "word", { start: 4, end: 8 });
    expect(thingsIn(things, word)).toEqual([{ id: "a", index: 0 }]);
  });

  it("moves the selection to the piece that holds the thing", () => {
    expect(shown(selectAround(things, "block", { id: "a", index: 2 })!, things)).toBe("only link.");
    expect(shown(selectAround(things, "sentence", { id: "a", index: 3 })!, things)).toBe(
      "only link.",
    );
  });

  it("uses a piece only when it is nothing but one thing", () => {
    expect(onlyThing(things, block("a", "only"))).toEqual({ id: "a", index: 2 });
    expect(onlyThing(things, block("a", "See"))).toBeNull();
    expect(onlyThing(things, block("c", "\uFFFC"))).toEqual({ id: "c", index: 0 });
    expect(onlyThing(things, { ...block("c", "\uFFFC"), size: "message" })).toBeNull();
  });
});

describe("scrolling", () => {
  const area = { top: 100, bottom: 500 };

  it.each([
    ["inside", { top: 200, bottom: 300 }, "start", true, 0],
    ["below the edge", { top: 480, bottom: 560 }, "start", true, 90],
    ["above the edge", { top: 90, bottom: 140 }, "start", true, -40],
    ["taller, from its start", { top: 450, bottom: 1450 }, "start", true, 320],
    ["taller, at its end", { top: 450, bottom: 1450 }, "end", true, 980],
    ["taller, with the moving end in view", { top: -500, bottom: 400 }, "end", false, 0],
    ["taller, with the moving end below", { top: -500, bottom: 540 }, "end", false, 70],
  ] as const)("shows a piece %s", (_, piece, edge, fill, expected) => {
    expect(scrollToShow(area, piece, edge, 30, fill)).toBe(expected);
  });

  it("reads a tall piece in pages, then lets the cursor move on", () => {
    let top = 130;
    const steps: number[] = [];
    for (;;) {
      const step = scrollThrough(area, { top, bottom: top + 900 }, 1, 30);
      if (step === null) break;
      steps.push(step);
      top -= step;
    }
    expect(steps).toEqual([340, 220]);
    expect(scrollThrough(area, { top, bottom: top + 900 }, -1, 30)).toBe(-340);
    expect(scrollThrough(area, { top: 200, bottom: 300 }, 1, 30)).toBeNull();
    expect(scrollThrough(area, { top: 600, bottom: 1600 }, 1, 30)).toBeNull();
  });
});
