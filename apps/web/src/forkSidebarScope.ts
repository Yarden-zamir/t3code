import { useUiStateStore } from "./uiStateStore";

/** Fork: the keys in scope of the sidebar. "is_not" keys name the hidden projects, so every other project is. */
export function sidebarScopeKeys(
  groups: ReadonlyArray<{ readonly projectKey: string }>,
): ReadonlyArray<string> {
  const { sidebarProjectScopeKeys: keys, sidebarProjectScopeOperator: operator } =
    useUiStateStore.getState();
  if (operator === "is" || keys.length === 0) return keys;
  return groups.map((group) => group.projectKey).filter((key) => !keys.includes(key));
}

/** Without keys the scope is everything, so it cannot say that every project is hidden. */
export const hidesEveryProject = (
  groups: ReadonlyArray<{ readonly projectKey: string }>,
): boolean =>
  groups.length > 0 &&
  sidebarScopeKeys(groups).length === 0 &&
  useUiStateStore.getState().sidebarProjectScopeKeys.length > 0;
