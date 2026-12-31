import type { IssueListFilters } from "@t3tools/client-runtime/issue-list";
import type { IssueListFilters as TrackerFilters } from "@t3tools/contracts/issue";
import * as Atom from "effect/reactivity/Atom";

/** Shared by the issue list and the screens that search a tracker for a label or person. */
export const issueListFiltersAtom = Atom.make<
  // Fork: the tracker's own filter fields, such as Jira's component and sprint.
  IssueListFilters & { readonly fields: TrackerFilters }
>({
  labels: [],
  assignee: null,
  fields: {},
}).pipe(Atom.keepAlive);
