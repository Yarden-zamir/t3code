/**
 * Whether the branch is its repository's default, by the Git state that earlier pull request
 * lookups remembered. It starts no Git: an unknown default counts as `main` or `master`.
 */
export function isKnownDefaultBranch(
  remembered: ReadonlyMap<string, { readonly value: string | null }>,
  cwd: string,
  branch: string,
): boolean {
  const valueOf = (key: string) => remembered.get(`${cwd}\u0000${key}`)?.value ?? null;
  const remotes = valueOf("remotes")?.split("\n") ?? [];
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  const defaultBranch = remote === undefined ? null : valueOf(`defaultBranch\u0000${remote}`);
  return defaultBranch === null
    ? branch === "main" || branch === "master"
    : branch === defaultBranch;
}
