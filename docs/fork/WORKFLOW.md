# Deliver a change to the T3 Code fork

## Ownership

Keep the task and its open decisions in T3 or the owning issue. Give each domain one writer and a queue. Run separate work in parallel. Queue changes that touch the same files. Transfer ownership before another writer edits, integrates or removes a checkout.

The fork skills extend the shared `agent-coordination` and `pr-workflow` skills. Use [fork-coordinate](../../.agents/skills/fork-coordinate/SKILL.md) for assignment, handback and independent review. Use [fork-pr-flow](../../.agents/skills/fork-pr-flow/SKILL.md) for checks, publication and release. Follow the [fork rules](../fork-agents.md#rules) and the owner's delivery scope.

## Evidence

1. Check recent work and the current behavior before assigning a fix. Reproduce the failure first. Compare suspected unrelated failures with the base.
2. Verify the affected callers and surfaces. Test refusal, cancellation, stale events, retries and restart for each applicable state.
3. Record the exact revision, results, remaining risks and owner at handback. Repeat affected checks when the inputs change.
4. Test the combined change. Check publication, merge, release and installed behavior separately. A queued action or a failed query gives no confirmation.
5. Close an item when the affected behavior works, or when the coordinator records a low-risk limit with its reason. Get the owner's approval before you change what they asked for or accept a material risk. Record the next action and its dependency for each open item.

For integrated checks, use [test-t3-app](../../.agents/skills/test-t3-app/SKILL.md) for web and desktop and [test-t3-mobile](../../.agents/skills/test-t3-mobile/SKILL.md) for mobile. Check changed states in both themes and at the relevant screen sizes. Use synthetic data for public evidence.

## Live systems

The coordinator owns authorized live operations. Use kitshn for remote machines. Protect credentials, personal data and unrelated work. Never write to live T3 userdata. Before a destructive action, identify ownership, what survives and how to recover. Follow the [fork release procedure](operations.md). Do not deploy a server by hand unless the owner asks.
