import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  assistantMessageText,
  projectsForPicker,
  recentThreadsForPicker,
  resolveAssistantProject,
  restorableText,
  screenTextDocument,
  sharedTextLabel,
} from "./forkAssistant.ts";
import type { EnvironmentProject } from "./models.ts";

const laptop = EnvironmentId.make("laptop");
const label = (environmentId: EnvironmentId) => (environmentId === laptop ? "Laptop" : "Server");

function project(id: string, workspaceRoot = `/work/${id}`): EnvironmentProject {
  return {
    environmentId: laptop,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

function thread(title: string, projectId: string, seen: string, archived = false) {
  return {
    title,
    projectId: ProjectId.make(projectId),
    environmentId: laptop,
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastVisitedAt: seen,
    archivedAt: archived ? "2026-01-02T00:00:00.000Z" : null,
  };
}

describe("assistant panel", () => {
  it("starts in the project of the last new thread, and falls back when it is gone", () => {
    const projects = [project("app"), project("scratch", "/scratch"), project("docs")];
    const resolve = (projectId: string, scratchRoot?: string) =>
      resolveAssistantProject({
        projects,
        recent: [null, { environmentId: laptop, projectId }],
        scratchWorkspaceRoot: () => scratchRoot,
      })?.id;
    expect(resolve("docs")).toBe("docs");
    expect(resolve("deleted", "/scratch")).toBe("scratch");
    expect(resolve("deleted")).toBe("app");
    expect(
      resolveAssistantProject({
        projects: [],
        recent: [],
        scratchWorkspaceRoot: () => undefined,
      }),
    ).toBeNull();
  });

  it("lists threads last opened first, and finds them by title and machine", () => {
    const threads = [
      thread("Fix login", "app", "2026-03-01T00:00:00.000Z"),
      thread("Write docs", "docs", "2026-03-03T00:00:00.000Z"),
      thread("Old archived", "app", "2026-03-09T00:00:00.000Z", true),
    ];
    const titles = (query: string) =>
      recentThreadsForPicker(threads, query, label).map((entry) => entry.title);
    expect(titles("")).toEqual(["Write docs", "Fix login"]);
    expect(titles(" laptop LOGIN ")).toEqual(["Fix login"]);
    expect(titles("server login")).toEqual([]);

    const projects = [project("app"), project("idle"), project("docs")];
    expect(projectsForPicker(projects, threads, "", label).map(({ id }) => id)).toEqual([
      "docs",
      "app",
      "idle",
    ]);
  });

  it("keeps attached text apart from what the owner wrote", () => {
    expect(
      assistantMessageText({ typed: " fix this ", sharedText: "one\ntwo", screenText: null }),
    ).toBe("fix this\n\nShared text:\n> one\n> two");
    expect(assistantMessageText({ typed: "", sharedText: " ", screenText: "Total" })).toBe(
      "Text on the screen:\n> Total",
    );
    expect(screenTextDocument({ appName: "Maps", appPackage: "com.maps", text: "Exit 4" })).toBe(
      "App: Maps (com.maps)\n\nExit 4",
    );
    expect(sharedTextLabel("a text\nthat is longer than the label")).toBe(
      "“a text that is longer th…”",
    );
  });

  it("gives unsent text back for a minute", () => {
    const unsent = { text: "half a thought", closedAt: 1_000 };
    expect(restorableText(unsent, 60_999)).toBe("half a thought");
    expect(restorableText(unsent, 61_000)).toBe("");
    expect(restorableText(null, 0)).toBe("");
  });
});
