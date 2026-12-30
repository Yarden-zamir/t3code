import {
  filterSidebarProjectGroups,
  type SidebarFilter,
  sidebarProjectGroupMemberKeys,
} from "./components/filters/sidebarFilters.logic";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";
import { useUiStateStore } from "./uiStateStore";

/**
 * Fork: the projects that the sidebar shows while some are hidden with "is not", as in
 * `useSidebarFilters`, or null while none are. The keys are `environmentId:projectId`.
 */
export function shownProjectKeys(
  groups: ReadonlyArray<SidebarProjectSnapshot>,
): ReadonlySet<string> | null {
  const { sidebarProjectScopeKeys: values, sidebarProjectScopeOperator: operator } =
    useUiStateStore.getState();
  if (operator !== "is_not") return null;
  const hidden: SidebarFilter = { field: "project", operator, values };
  const shown = filterSidebarProjectGroups(groups, [hidden]);
  return shown === groups ? null : sidebarProjectGroupMemberKeys(shown);
}
