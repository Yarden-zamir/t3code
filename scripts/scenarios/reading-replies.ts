/** Fork: made-up replies with every kind of block that a reader meets in a chat. */
import type { ScriptedReply } from "./reading-agent.ts";

const PAGE = `<!doctype html><html><body style="padding:12px">
<h2 style="margin:0 0 8px">Watering planner</h2>
<p>Read the <a href="https://example.com/watering">watering guide</a> first.</p>
<label>Bed <input id="bed" placeholder="Name"></label>
<button id="add">Add bed</button>
<p id="out">No beds yet</p>
<script>
document.getElementById("add").addEventListener("click", () => {
  document.getElementById("out").textContent = "Beds: " + (document.getElementById("bed").value || "unnamed");
});
</script></body></html>`;

const code = Array.from(
  { length: 60 },
  (_, line) => `  plan.push({ week: ${line + 1}, water: ${(line * 7) % 30} });`,
).join("\n");

export const GARDEN_REPLIES = {
  "Plan the garden": {
    text: `The garden has three beds. Each bed gets its own plan, and the plan changes with the season. Note: the north bed stays in the shade.

## Beds

1. **Herbs** grow near the kitchen. They need little water.
   - Basil likes the sun.
   - Mint spreads, so keep it in a pot.
     - A clay pot dries out faster.
2. **Tomatoes** go to the south wall.
3. **Beans** climb the fence.

Read the [planting guide](https://example.com/guide) and the [frost table](https://example.com/frost) before you start.

[Seed catalogue](https://example.com/seeds)

| Bed | Water | Sun |
| --- | --- | --- |
| Herbs | 2 l | 6 h |
| Tomatoes | 5 l | 8 h |
| Beans | 3 l | 5 h |

> A plan is only a start. Look at the soil every morning.

The settings are in \`README.md\`, and the area is $a \\times b$ square metres.

\`\`\`ts
const plan: Array<{ week: number; water: number }> = [];

export function water(days: number) {
  return plan.slice(0, days);
}
\`\`\`

That is all for the first week.`,
  },
  "Show the whole year": {
    text: `The full year is one long list of weeks.

\`\`\`ts
const plan = [];
${code}
\`\`\`

Every line is one week. Change the numbers as you like.`,
  },
  "Make a planner page": {
    page: { title: "Watering planner", html: PAGE, height: 220 },
    text: "The planner is above. Type a name and press the button.",
  },
  "Check the tools": {
    commands: ["ls tools", "cat tools/list.txt"],
    text: "All tools are there. The spade needs a new handle.",
  },
  "Show the extras": {
    text: `The notes are in [README.md](README.md).

<details><summary>Tools for spring</summary>

A spade and a rake.

</details>

- [x] Buy seeds
- [ ] Mix the soil

$
a + b = c
$

![The plan](plan.svg)

The picture shows all three beds.`,
  },
  "Tell me more": {
    everyMs: 40,
    text: Array.from(
      { length: 14 },
      (_, index) =>
        `Part ${index + 1} is about the soil in bed ${index + 1}. It holds water well, and it needs **compost** in spring. The next part goes on from there.`,
    ).join("\n\n"),
  },
} satisfies Record<string, ScriptedReply>;
