# Subagents and delegation

For parallel edits, ask the agent to delegate each task in a separate Git worktree. **Uncommitted edits stay behind.** Without isolation, agents can edit the same files.

- **Same project**. The worktree starts at the parent thread's commit. Commit any required edits first.
- **Another project on the same machine**. The task runs in that project's folder, or in a worktree from its default branch. Moving the parent to another project leaves the task where it is. Deleting the parent or removing its project also deletes the task.
- **[Linked machine](./remote-access.md#link-another-environment)**. The worktree uses the target project's remote default branch when available. If it needs changes from your feature branch, give the agent a patch or a commit it can fetch.

Use `@` to suggest another model. A delegated agent can't exceed the parent's [permissions](./permission-modes.md).

Expand the work duration or tap the mobile agent count. Open a delegated thread to send instructions or approve work. Provider-native agents are read-only here. Message their parent instead.

Stopping the parent also stops delegated work. Finish or cancel it before archiving.

**PR watching**: A subagent watches the pull requests it opened or pushed to. It handles failed checks and comments itself, and each result goes to the parent thread. Among a thread and all subagents below it, only one watches a pull request at a time. When a parent merges it with T3's merge tool, the watch ends without waking the subagent. After a merge in the shell, the subagent wakes once and reports it. Archiving or settling a parent ends the watches of the subagents below it. To start one there again, open the parent first. A parent does not settle by itself while one of them watches. A cancelled subagent reports again once you or the parent give it new work. Work that starts while the parent is settled is not reported when the parent comes back, until the subagent gets new work. A subagent on a linked machine does not watch, and reports the open checks instead.
