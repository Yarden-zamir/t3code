---
name: fork-pr-flow
description: Use when checking, publishing, merging or verifying a T3 Code fork change.
---

# Deliver the T3 Code fork

Follow the [delivery workflow](../../../docs/fork/WORKFLOW.md) and [fork operations](../../../docs/fork/operations.md). A request to fix or change something covers publication, merge and release verification. Respect any narrower scope the owner sets.

1. Check ownership and local changes. Stage exact paths. Use conventional commits without tool credits.
2. Test the affected behavior and update inaccurate documentation. Verify visible changes in the client. Keep captures outside the repository.
3. For ordinary changes, run `vp run check:changed origin/main` for T3 and `vp run fork:check` for fork-specific coverage. Use the separate [sync procedure](../../../docs/fork-agents.md) for upstream merges.
4. Confirm the coordinator completed [review-loop](../review-loop/SKILL.md) for this revision before publication. Resolve findings and repeat affected checks after changes.
5. Open a draft on the fork. Start the description with 🤖. Fill the template with the outcome, evidence, review and reasons for material decisions. Attach sanitized visual evidence for UI changes.
6. The coordinator checks the revision, required checks and reviews. Answer and resolve bot threads. Watch pending checks through T3. Mark ready and merge only the verified revision.
7. Confirm the merge on the target. After the [release](../../../docs/fork/operations.md#daily-release) that includes the change, check the release revision, installed version and changed behavior. Report any unverified boundary.

If the target changes, inspect the combined tree before changing the candidate. Check a suspected unrelated failure against the base.
