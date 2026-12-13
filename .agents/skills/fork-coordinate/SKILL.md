---
name: fork-coordinate
description: Use when assigning, reviewing or receiving work in the T3 Code fork.
---

# Coordinate the T3 Code fork

Follow the [delivery workflow](../../../docs/fork/WORKFLOW.md). Honor the owner's model choices.

## Assign

Check the current owner, checkout, base and local edits. Give each writer the outcome, observed problem, hypotheses, owned paths, constraints, prohibited effects, acceptance evidence and publication authority. Include the source session, relevant preferences and tools. Use an isolated worktree for independent implementation. Keep shared reviews read-only. Wait for completion events.

## Receive

Only the final message starts with `FINAL REPORT`. Require the revision, changed surfaces, checks, results, gaps, risks and explicit ownership release. Never edit a writer’s checkout during verification. Confirm the writer stopped and released ownership. Inspect HEAD and dirty paths after handback. Integrate from the returned revision. A timeout does not transfer ownership.

## Challenge

The coordinator runs [review-loop](../review-loop/SKILL.md) for a fresh independent review of an immutable revision. Ask the reviewer to test the most consequential claims about trust boundaries, irreversible actions, permissions, data loss, concurrency and distributed changes. Separate confirmed defects from risks. Record a fix and evidence, a reasoned rejection or a tracked follow-up for each material finding.

## Operate

The coordinator verifies the installed revision, user journey and recovery path. Stop your own dev server with `node scripts/fork-dev-server.ts stop`. Use `node scripts/fork-dev-server.ts orphans` for diagnostics. Before cleanup, check active and resumable work, local changes and ignored files. Preserve local data and release the checkout only when no owner still needs it.
