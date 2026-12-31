import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { isScratchProject } from "./projects.ts";

/** Fork: the rules of the Android assistant panel: where it sends, and what a message holds. */

/** How many recent threads the picker lists before a search. */
const RECENT_THREAD_LIMIT = 8;
/** A search lists more matches, but stays bounded so the picker opens fast. */
const SEARCH_RESULT_LIMIT = 30;

/**
 * The project of a new thread: the first of `recent` that exists, then the one for threads without
 * a project, then the first.
 */
export function resolveAssistantProject(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly recent: ReadonlyArray<
    { readonly environmentId: string; readonly projectId: string } | null | undefined
  >;
  readonly scratchWorkspaceRoot: (environmentId: EnvironmentId) => string | null | undefined;
}): EnvironmentProject | null {
  const { projects, recent } = input;
  const known = recent.flatMap(
    (ref) =>
      projects.find(
        (project) => project.environmentId === ref?.environmentId && project.id === ref.projectId,
      ) ?? [],
  );
  return (
    known[0] ??
    projects.find((project) =>
      isScratchProject(project, input.scratchWorkspaceRoot(project.environmentId)),
    ) ??
    projects[0] ??
    null
  );
}

type PickerThread = Pick<
  EnvironmentThreadShell,
  "title" | "archivedAt" | "updatedAt" | "lastVisitedAt" | "environmentId" | "projectId"
>;
type PickerProject = Pick<EnvironmentProject, "id" | "environmentId" | "title">;
type EnvironmentLabel = (environmentId: EnvironmentId) => string;

const lastSeen = (thread: PickerThread) => thread.lastVisitedAt ?? thread.updatedAt;

/** Every word of the query has to be in the title or the machine's name. */
function matcher(query: string, label: EnvironmentLabel) {
  const words = query.toLocaleLowerCase().split(" ").filter(Boolean);
  return (entry: { readonly title: string; readonly environmentId: EnvironmentId }) => {
    const text = `${entry.title} ${label(entry.environmentId)}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  };
}

/** Unarchived threads, last opened first. */
export function recentThreadsForPicker<Thread extends PickerThread>(
  threads: ReadonlyArray<Thread>,
  query: string,
  label: EnvironmentLabel,
): ReadonlyArray<Thread> {
  const matches = matcher(query, label);
  return threads
    .filter((thread) => thread.archivedAt === null && matches(thread))
    .sort((left, right) => lastSeen(right).localeCompare(lastSeen(left)))
    .slice(0, query.trim() === "" ? RECENT_THREAD_LIMIT : SEARCH_RESULT_LIMIT);
}

/** Projects, the one with the latest thread activity first. */
export function projectsForPicker<Project extends PickerProject>(
  projects: ReadonlyArray<Project>,
  threads: ReadonlyArray<PickerThread>,
  query: string,
  label: EnvironmentLabel,
): ReadonlyArray<Project> {
  const latestByProject = new Map<string, string>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const key = `${thread.environmentId}:${thread.projectId}`;
    const seen = lastSeen(thread);
    if ((latestByProject.get(key) ?? "") < seen) latestByProject.set(key, seen);
  }
  const latest = (project: Project) =>
    latestByProject.get(`${project.environmentId}:${project.id}`) ?? "";
  return projects
    .filter(matcher(query, label))
    .sort(
      (left, right) =>
        latest(right).localeCompare(latest(left)) || left.title.localeCompare(right.title),
    );
}

/** One line of a shared text, short enough for a pill. */
export function sharedTextLabel(text: string, limit = 24): string {
  const flat = text.split(/\s+/).filter(Boolean).join(" ");
  return flat.length > limit ? `“${flat.slice(0, limit).trimEnd()}…”` : `“${flat}”`;
}

/** The screen text, headed by the app that showed it. */
export function screenTextDocument(input: {
  readonly appName: string;
  readonly appPackage: string;
  readonly text: string;
}): string {
  const app = [input.appName, input.appPackage && `(${input.appPackage})`]
    .filter(Boolean)
    .join(" ");
  // oxlint-disable-next-line t3code/no-untranslated-copy -- text sent to the agent
  return app ? `App: ${app}\n\n${input.text}` : input.text;
}

const quote = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** The message: what the owner wrote, then each attached text as a quote under its own heading. */
export function assistantMessageText(input: {
  readonly typed: string;
  readonly sharedText: string | null;
  /** Only for a server that takes no files; otherwise the screen text is one. */
  readonly screenText: string | null;
}): string {
  return [
    input.typed.trim(),
    input.sharedText?.trim() ? `Shared text:\n${quote(input.sharedText)}` : "",
    input.screenText?.trim() ? `Text on the screen:\n${quote(input.screenText)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** How long unsent text comes back after the panel closed. */
const UNSENT_TEXT_LIFETIME_MS = 60_000;

export function restorableText(
  unsent: { readonly text: string; readonly closedAt: number } | null,
  now: number,
): string {
  return unsent !== null && now - unsent.closedAt < UNSENT_TEXT_LIFETIME_MS ? unsent.text : "";
}
