import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  IssueTrackerAccountId,
  IssueTrackerKind,
  type IssueTrackerProjectBinding,
  ProjectId,
} from "@t3tools/contracts";
import type {
  IssueTrackerApi,
  StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import { IssueTrackerAccount } from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

const LINEAR = IssueTrackerKind.make("linear");
const JIRA = IssueTrackerKind.make("jira");
const at = "2026-07-01T00:00:00Z";

/** A tracker with its own host that declares neither reactions, issue types nor filters. */
const fakeTracker = (
  kind: IssueTrackerKind,
  overrides: Partial<IssueTrackerApi> = {},
): StandaloneIssueTrackerApi => ({
  kind,
  capabilities: {
    create: true,
    edit: true,
    comment: true,
    labels: true,
    assignees: true,
    reactions: false,
    templates: false,
    linkedPullRequests: true,
    events: true,
    search: true,
  },
  standalone: {
    tracker: kind,
    displayName: kind,
    host: `${kind}.app`,
    scopeNoun: "team",
    credential: { label: "Personal API key", helpUrl: null },
  },
  parseIssueUrl: () => null,
  probeCredential: () => Effect.succeed({ account: "julius", scopes: [] }),
  getViewer: () => Effect.succeed("julius"),
  listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
  getIssue: () => Effect.die("no issue is read in full"),
  getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
  ...overrides,
});

/** The service over one project per binding. */
const makeService = Effect.fnUntraced(function* (input: {
  readonly trackers: ReadonlyArray<IssueTrackerApi>;
  readonly bindings: Record<string, IssueTrackerProjectBinding>;
}) {
  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
      for (const [id, binding] of Object.entries(input.bindings)) {
        const projectId = ProjectId.make(id);
        yield* projects.apply({
          sequence: 0,
          eventId: EventId.make(`seed:${id}`),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: at,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: id,
            workspaceRoot: `/w/${id}`,
            defaultModelSelection: null,
            scripts: [],
            createdAt: at,
            updatedAt: at,
          },
        });
        yield* bindings.set({ projectId, binding, updatedAt: at });
      }
    }),
  );
  const services = yield* Layer.build(
    IssueService.layer.pipe(
      Layer.provide(
        Layer.succeed(
          IssueTrackerRegistry.IssueTrackerRegistry,
          IssueTrackerRegistry.fromTrackers(input.trackers),
        ),
      ),
      Layer.provide(layerSeed),
      Layer.provide(IssueTrackerBindings.layer),
      Layer.provide(makeMcpTestBaseLayer({ name: "issue-service-fork" })),
    ),
  );
  return Context.get(services, IssueService.IssueService);
});

describe("IssueService", () => {
  it.effect("reads filter choices once for projects that share a tracker scope", () =>
    Effect.gen(function* () {
      const reads: Array<string> = [];
      const service = yield* makeService({
        trackers: [
          fakeTracker(LINEAR, {
            listCandidates: (input) =>
              Effect.gen(function* () {
                const account = (yield* IssueTrackerAccount) ?? "first";
                reads.push(`${account} ${input.query ?? ""}`.trim());
                return { labels: [], assignees: [], truncated: false };
              }),
          }),
        ],
        bindings: {
          web: { tracker: LINEAR, scope: "ENG" },
          api: { tracker: LINEAR, scope: "ENG" },
          home: { tracker: LINEAR, accountId: IssueTrackerAccountId.make("second"), scope: "ENG" },
        },
      });
      const scope = (projectId: string) => ({
        projectId: ProjectId.make(projectId),
        tracker: LINEAR,
        host: "linear.app",
        scope: "ENG",
      });
      // Many projects bound to one Jira project cost the tracker one read.
      yield* Effect.all([service.candidates(scope("web")), service.candidates(scope("api"))], {
        concurrency: "unbounded",
      });
      yield* service.candidates(scope("api"));
      expect(reads).toEqual(["first"]);
      // Another account may see other choices, and a people search is never shared.
      yield* service.candidates(scope("home"));
      yield* service.candidates({ ...scope("web"), query: "ada" });
      expect(reads).toEqual(["first", "second", "first ada"]);
    }),
  );

  it.effect("refuses what the tracker did not declare before calling it", () =>
    Effect.gen(function* () {
      let calls = 0;
      const count = Effect.sync(() => {
        calls += 1;
      });
      const service = yield* makeService({
        trackers: [
          fakeTracker(LINEAR, {
            setState: () => count,
            setReaction: () => count,
            create: () =>
              count.pipe(
                Effect.as({
                  key: "ENG-2",
                  displayKey: "ENG-2",
                  url: "https://linear.app/acme/issue/ENG-2",
                }),
              ),
          }),
        ],
        bindings: { web: { tracker: LINEAR, scope: "ENG" } },
      });
      const ref = {
        projectId: ProjectId.make("web"),
        tracker: LINEAR,
        scope: "ENG",
        key: "ENG-1",
      };

      // The state is the tracker's own name, passed through: the tracker is what proves it.
      yield* service.setState({ ...ref, state: "In Review" });
      const reaction = yield* Effect.flip(
        service.react({ ...ref, content: "heart", reacted: true }),
      );
      expect(reaction._tag).toBe("IssueOperationError");
      const typed = yield* Effect.flip(
        service.create({
          ...ref,
          title: "T",
          body: "",
          labels: [],
          assignees: [],
          issueType: "Bug",
        }),
      );
      expect(typed.message).toContain("issue types");
      expect(calls).toBe(1);
    }),
  );

  it.effect("skips a tracker that does not declare a filtered field", () =>
    Effect.gen(function* () {
      const listed: string[] = [];
      const recorded = (kind: IssueTrackerKind) =>
        fakeTracker(kind, {
          listIssues: (input) =>
            Effect.sync(() => {
              listed.push(`${input.host} ${input.scope}`);
              return { items: [], nextCursor: null };
            }),
        });
      const linear = recorded(LINEAR);
      const service = yield* makeService({
        trackers: [
          recorded(JIRA),
          { ...linear, capabilities: { ...linear.capabilities, filters: ["cycle"] } },
        ],
        bindings: {
          web: { tracker: LINEAR, scope: "ENG", additionalScopes: ["OPS"] },
          api: { tracker: JIRA, scope: "API" },
        },
      });
      yield* service.list({ state: "open" });
      expect(listed.toSorted()).toEqual(["jira.app API", "linear.app ENG", "linear.app OPS"]);
      listed.length = 0;
      yield* service.list({ state: "open", filters: { cycle: ["7"] } });
      expect(listed.toSorted()).toEqual(["linear.app ENG", "linear.app OPS"]);
    }),
  );
});
