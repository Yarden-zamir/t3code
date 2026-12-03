import type { IssueSavedView } from "../../persistence/mobile-preferences";

export type IssueSavedViewScope = Omit<IssueSavedView, "id" | "name">;

export function issueViewMatches(view: IssueSavedViewScope, scope: IssueSavedViewScope) {
  const key = (value: IssueSavedViewScope) =>
    JSON.stringify([
      value.query.trim(),
      value.state,
      value.involvement,
      value.sort,
      [...value.labels].sort(),
      value.assignee?.login ?? null,
      Object.entries(value.fields ?? {})
        .map(([field, values]) => [field, [...values].sort()] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ]);
  return key(view) === key(scope);
}
