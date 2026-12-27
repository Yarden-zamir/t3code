import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  AuthSessionId,
  EnvironmentId,
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { AuthBrowserExtensionScopes, AuthStandardClientScopes } from "./auth.ts";
import { EnvironmentMachineKind } from "./environment.ts";
import { IssueTrackerKind } from "./issue.ts";
import { ProviderSnapshotIcon } from "./forkProviderTypeIcons.ts";
import { ProjectIconOverride } from "./projectIcon.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { EnvironmentTheme } from "./server.ts";
import { StoredThreadCardLayout } from "./slotLayout.ts";

// Older SSH hosts do not grant extension:* scopes; avoid re-pairing standard clients on every connect.
const EXTENSION_SCOPE_SET = new Set<string>(AuthBrowserExtensionScopes);
export const FORK_REQUIRED_STANDARD_CLIENT_SCOPES = AuthStandardClientScopes.filter(
  (scope) => !EXTENSION_SCOPE_SET.has(scope),
);

const BROWSER_EXTENSION_MAX_CARDS_DEFAULT = 8;
export const BROWSER_EXTENSION_MAX_CARDS_MIN = 1;
export const BROWSER_EXTENSION_MAX_CARDS_MAX = 50;
const BROWSER_EXTENSION_MAX_CUSTOM_HOSTS = 20;
const BROWSER_EXTENSION_MAX_TEMPLATE_LENGTH = 2000;

export const DEFAULT_BROWSER_EXTENSION_TEMPLATES = {
  pr: "Look at PR #{{number}} ({{title}}): {{url}}",
  prComment: "Address this review comment by @{{author}} on {{url}}:\n\n> {{body}}",
  ciCheck: 'Investigate failing check "{{checkName}}" on PR #{{number}} ({{checkUrl}})',
  issue: "Look at {{key}} ({{title}}): {{url}}",
  issueComment: "Look at this comment by {{author}} on {{key}} ({{url}}):\n\n> {{body}}",
  page: "Look at {{title}}: {{url}}\n\n{{selection}}",
} as const;

const ExtensionTemplate = Schema.String.check(
  Schema.isMaxLength(BROWSER_EXTENSION_MAX_TEMPLATE_LENGTH),
);

export const BrowserExtensionTemplates = Schema.Struct({
  pr: ExtensionTemplate.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_EXTENSION_TEMPLATES.pr)),
  ),
  prComment: ExtensionTemplate.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_EXTENSION_TEMPLATES.prComment)),
  ),
  ciCheck: ExtensionTemplate.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_EXTENSION_TEMPLATES.ciCheck)),
  ),
  issue: ExtensionTemplate.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_EXTENSION_TEMPLATES.issue)),
  ),
  issueComment: ExtensionTemplate.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_EXTENSION_TEMPLATES.issueComment)),
  ),
  /** Any page sent from the right-click menu or the popup; `selection` is the quoted text. */
  page: ExtensionTemplate.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_EXTENSION_TEMPLATES.page)),
  ),
});
export type BrowserExtensionTemplates = typeof BrowserExtensionTemplates.Type;

export const BrowserExtensionTemplatesPatch = Schema.Struct({
  pr: Schema.optionalKey(ExtensionTemplate),
  prComment: Schema.optionalKey(ExtensionTemplate),
  ciCheck: Schema.optionalKey(ExtensionTemplate),
  issue: Schema.optionalKey(ExtensionTemplate),
  issueComment: Schema.optionalKey(ExtensionTemplate),
  page: Schema.optionalKey(ExtensionTemplate),
});
export type BrowserExtensionTemplatesPatch = typeof BrowserExtensionTemplatesPatch.Type;

export const BrowserExtensionEnabledSites = Schema.Struct({
  github: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  jira: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  customJiraHosts: Schema.Array(TrimmedNonEmptyString)
    .check(Schema.isMaxLength(BROWSER_EXTENSION_MAX_CUSTOM_HOSTS))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type BrowserExtensionEnabledSites = typeof BrowserExtensionEnabledSites.Type;

export const BrowserExtensionEnabledSitesPatch = Schema.Struct({
  github: Schema.optionalKey(Schema.Boolean),
  jira: Schema.optionalKey(Schema.Boolean),
  customJiraHosts: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).check(
      Schema.isMaxLength(BROWSER_EXTENSION_MAX_CUSTOM_HOSTS),
    ),
  ),
});
export type BrowserExtensionEnabledSitesPatch = typeof BrowserExtensionEnabledSitesPatch.Type;

export const BrowserExtensionOpenTarget = Schema.Literals(["desktop", "web"]);
export type BrowserExtensionOpenTarget = typeof BrowserExtensionOpenTarget.Type;

export const BrowserExtensionSettings = Schema.Struct({
  enabledSites: BrowserExtensionEnabledSites.pipe(
    Schema.withDecodingDefault(Effect.succeed({ github: true, jira: true, customJiraHosts: [] })),
  ),
  showListBadges: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  includeArchived: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  includeSubagents: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  maxCardsPerPage: Schema.Int.check(
    Schema.isBetween({
      minimum: BROWSER_EXTENSION_MAX_CARDS_MIN,
      maximum: BROWSER_EXTENSION_MAX_CARDS_MAX,
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(BROWSER_EXTENSION_MAX_CARDS_DEFAULT))),
  openTarget: BrowserExtensionOpenTarget.pipe(
    Schema.withDecodingDefault(Effect.succeed("desktop" as const)),
  ),
  templates: BrowserExtensionTemplates.pipe(
    Schema.withDecodingDefault(Effect.succeed({ ...DEFAULT_BROWSER_EXTENSION_TEMPLATES })),
  ),
});
export type BrowserExtensionSettings = typeof BrowserExtensionSettings.Type;

export const DEFAULT_BROWSER_EXTENSION_SETTINGS: BrowserExtensionSettings = {
  enabledSites: { github: true, jira: true, customJiraHosts: [] },
  showListBadges: true,
  includeArchived: false,
  includeSubagents: false,
  maxCardsPerPage: BROWSER_EXTENSION_MAX_CARDS_DEFAULT,
  openTarget: "desktop",
  templates: { ...DEFAULT_BROWSER_EXTENSION_TEMPLATES },
};

export const BrowserExtensionSettingsPatch = Schema.Struct({
  enabledSites: Schema.optionalKey(BrowserExtensionEnabledSitesPatch),
  showListBadges: Schema.optionalKey(Schema.Boolean),
  includeArchived: Schema.optionalKey(Schema.Boolean),
  includeSubagents: Schema.optionalKey(Schema.Boolean),
  maxCardsPerPage: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({
        minimum: BROWSER_EXTENSION_MAX_CARDS_MIN,
        maximum: BROWSER_EXTENSION_MAX_CARDS_MAX,
      }),
    ),
  ),
  openTarget: Schema.optionalKey(BrowserExtensionOpenTarget),
  templates: Schema.optionalKey(BrowserExtensionTemplatesPatch),
});
export type BrowserExtensionSettingsPatch = typeof BrowserExtensionSettingsPatch.Type;

export function applyBrowserExtensionSettingsPatch(
  current: BrowserExtensionSettings,
  patch: BrowserExtensionSettingsPatch,
): BrowserExtensionSettings {
  return {
    enabledSites: {
      github: patch.enabledSites?.github ?? current.enabledSites.github,
      jira: patch.enabledSites?.jira ?? current.enabledSites.jira,
      customJiraHosts: patch.enabledSites?.customJiraHosts ?? current.enabledSites.customJiraHosts,
    },
    showListBadges: patch.showListBadges ?? current.showListBadges,
    includeArchived: patch.includeArchived ?? current.includeArchived,
    includeSubagents: patch.includeSubagents ?? current.includeSubagents,
    maxCardsPerPage: patch.maxCardsPerPage ?? current.maxCardsPerPage,
    openTarget: patch.openTarget ?? current.openTarget,
    templates: {
      pr: patch.templates?.pr ?? current.templates.pr,
      prComment: patch.templates?.prComment ?? current.templates.prComment,
      ciCheck: patch.templates?.ciCheck ?? current.templates.ciCheck,
      issue: patch.templates?.issue ?? current.templates.issue,
      issueComment: patch.templates?.issueComment ?? current.templates.issueComment,
      page: patch.templates?.page ?? current.templates.page,
    },
  };
}

export const BrowserExtensionClientRecord = Schema.Struct({
  sessionId: AuthSessionId,
  label: Schema.String,
  browser: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  connected: Schema.Boolean,
  lastSeenAt: IsoDateTime,
  settings: BrowserExtensionSettings,
});
export type BrowserExtensionClientRecord = typeof BrowserExtensionClientRecord.Type;

export const BrowserExtensionUpdateSettingsRpcInput = Schema.Struct({
  sessionId: AuthSessionId,
  patch: BrowserExtensionSettingsPatch,
});
export type BrowserExtensionUpdateSettingsRpcInput =
  typeof BrowserExtensionUpdateSettingsRpcInput.Type;

export class BrowserExtensionError extends Schema.TaggedError<BrowserExtensionError>()(
  "BrowserExtensionError",
  {
    code: Schema.Literals(["not_found", "not_linked", "forbidden", "invalid", "unavailable"]),
    message: Schema.String,
  },
) {}

export const BrowserExtensionProviderVisual = Schema.Struct({
  id: ProviderInstanceId,
  driverKind: ProviderDriverKind,
  displayName: Schema.String,
  accentColor: Schema.NullOr(Schema.String),
  customIcon: Schema.NullOr(ProviderSnapshotIcon),
  acpIconUrl: Schema.NullOr(Schema.String),
  showBadge: Schema.Boolean,
});
export type BrowserExtensionProviderVisual = typeof BrowserExtensionProviderVisual.Type;

export const BrowserExtensionEnvironmentInfo = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  machine: Schema.NullOr(EnvironmentMachineKind),
});
export type BrowserExtensionEnvironmentInfo = typeof BrowserExtensionEnvironmentInfo.Type;

export const BrowserExtensionAppearance = Schema.Struct({
  defaultTheme: Schema.NullOr(Schema.String),
  defaultAppearance: Schema.NullOr(Schema.Literals(["light", "dark", "system"])),
  theme: Schema.NullOr(EnvironmentTheme),
  threadCardLayout: Schema.NullOr(StoredThreadCardLayout),
  providers: Schema.Array(BrowserExtensionProviderVisual),
  environment: BrowserExtensionEnvironmentInfo,
});
export type BrowserExtensionAppearance = typeof BrowserExtensionAppearance.Type;

export const BrowserExtensionThreadStatus = Schema.Literals([
  "approval",
  "input",
  "request",
  "preparing",
  "working",
  "waiting",
  "limited",
  "failed",
  "ready",
]);
export type BrowserExtensionThreadStatus = typeof BrowserExtensionThreadStatus.Type;

export const BrowserExtensionMatchReason = Schema.Literals([
  "pr-link",
  "issue-link",
  "cross-link",
  "branch",
  "repository",
  "recent",
]);
export type BrowserExtensionMatchReason = typeof BrowserExtensionMatchReason.Type;

export const BrowserExtensionWatchTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("pull-request"),
    host: TrimmedNonEmptyString,
    repository: TrimmedNonEmptyString,
    number: PositiveInt,
    watching: Schema.Boolean,
    ended: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("issue"),
    tracker: IssueTrackerKind,
    host: TrimmedNonEmptyString,
    scope: TrimmedNonEmptyString,
    key: TrimmedNonEmptyString,
    watching: Schema.Boolean,
  }),
]);
export type BrowserExtensionWatchTarget = typeof BrowserExtensionWatchTarget.Type;

export const BrowserExtensionCardPullRequest = Schema.Struct({
  repository: Schema.String,
  number: PositiveInt,
  url: Schema.String,
  state: Schema.NullOr(Schema.Literals(["open", "closed", "merged"])),
  watching: Schema.Boolean,
});
export type BrowserExtensionCardPullRequest = typeof BrowserExtensionCardPullRequest.Type;

export const BrowserExtensionCardIssue = Schema.Struct({
  tracker: IssueTrackerKind,
  key: Schema.String,
  displayKey: Schema.String,
  title: Schema.String,
  url: Schema.String,
  watching: Schema.Boolean,
});
export type BrowserExtensionCardIssue = typeof BrowserExtensionCardIssue.Type;

export const BrowserExtensionThreadCard = Schema.Struct({
  id: ThreadId,
  environmentId: EnvironmentId,
  environmentLabel: Schema.String,
  environmentMachine: Schema.NullOr(EnvironmentMachineKind),
  projectId: ProjectId,
  projectTitle: Schema.String,
  projectIcon: Schema.NullOr(ProjectIconOverride),
  projectFaviconDataUrl: Schema.NullOr(Schema.String),
  title: Schema.String,
  branch: Schema.NullOr(Schema.String),
  hasWorktree: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  activityAt: IsoDateTime,
  archived: Schema.Boolean,
  settled: Schema.Boolean,
  pinned: Schema.Boolean,
  unread: Schema.Boolean,
  woke: Schema.Boolean,
  status: BrowserExtensionThreadStatus,
  statusStartedAt: Schema.NullOr(IsoDateTime),
  goal: Schema.NullOr(
    Schema.Struct({
      objective: Schema.String,
      status: Schema.String,
    }),
  ),
  subagent: Schema.Boolean,
  lineage: Schema.NullOr(Schema.Literals(["fork", "subagent"])),
  modelLabel: Schema.String,
  runtimeMode: RuntimeMode,
  plan: Schema.NullOr(Schema.Literals(["mode", "ready"])),
  backgroundTaskCount: Schema.NullOr(Schema.Int),
  subagentCount: Schema.NullOr(Schema.Int),
  messageCount: Schema.NullOr(Schema.Int),
  lastError: Schema.NullOr(Schema.String),
  limitResetAt: Schema.NullOr(IsoDateTime),
  providerIds: Schema.Array(ProviderInstanceId),
  pullRequests: Schema.Array(BrowserExtensionCardPullRequest),
  issues: Schema.Array(BrowserExtensionCardIssue),
  matchReason: BrowserExtensionMatchReason,
  relevanceScore: Schema.Number,
  linkedWatchTarget: Schema.NullOr(BrowserExtensionWatchTarget),
});
export type BrowserExtensionThreadCard = typeof BrowserExtensionThreadCard.Type;

export const BrowserExtensionMatchQuery = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("github-pr"),
    host: Schema.optionalKey(TrimmedNonEmptyString),
    repository: TrimmedNonEmptyString,
    number: PositiveInt,
    headBranch: Schema.optionalKey(Schema.NullOr(Schema.String)),
    title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("github-issue"),
    host: Schema.optionalKey(TrimmedNonEmptyString),
    repository: TrimmedNonEmptyString,
    number: PositiveInt,
    title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("github-branch"),
    host: Schema.optionalKey(TrimmedNonEmptyString),
    repository: TrimmedNonEmptyString,
    branch: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("github-repo"),
    host: Schema.optionalKey(TrimmedNonEmptyString),
    repository: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("jira-issue"),
    host: Schema.optionalKey(TrimmedNonEmptyString),
    key: TrimmedNonEmptyString,
    projectKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
]);
export type BrowserExtensionMatchQuery = typeof BrowserExtensionMatchQuery.Type;

export const BrowserExtensionMatchRequest = Schema.Struct({
  query: BrowserExtensionMatchQuery,
  includeArchived: Schema.optionalKey(Schema.Boolean),
  includeSubagents: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type BrowserExtensionMatchRequest = typeof BrowserExtensionMatchRequest.Type;

export const BrowserExtensionMatchBatchItem = Schema.Struct({
  itemKey: TrimmedNonEmptyString,
  query: BrowserExtensionMatchQuery,
});
export type BrowserExtensionMatchBatchItem = typeof BrowserExtensionMatchBatchItem.Type;

export const BrowserExtensionMatchBatchRequest = Schema.Struct({
  items: Schema.Array(BrowserExtensionMatchBatchItem).check(Schema.isMaxLength(200)),
  includeArchived: Schema.optionalKey(Schema.Boolean),
  includeSubagents: Schema.optionalKey(Schema.Boolean),
  limitPerItem: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
});
export type BrowserExtensionMatchBatchRequest = typeof BrowserExtensionMatchBatchRequest.Type;

export const BrowserExtensionWatchRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("pull-request"),
    threadId: ThreadId,
    host: TrimmedNonEmptyString,
    repository: TrimmedNonEmptyString,
    number: PositiveInt,
    watching: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("issue"),
    threadId: ThreadId,
    tracker: IssueTrackerKind,
    host: TrimmedNonEmptyString,
    scope: TrimmedNonEmptyString,
    key: TrimmedNonEmptyString,
    watching: Schema.Boolean,
  }),
]);
export type BrowserExtensionWatchRequest = typeof BrowserExtensionWatchRequest.Type;

export const BrowserExtensionBootstrapResponse = Schema.Struct({
  sessionId: AuthSessionId,
  scopes: Schema.Array(Schema.String),
  appearance: BrowserExtensionAppearance,
  settings: BrowserExtensionSettings,
});
export type BrowserExtensionBootstrapResponse = typeof BrowserExtensionBootstrapResponse.Type;

export const BrowserExtensionStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("settingsUpdated"),
    settings: BrowserExtensionSettings,
  }),
  Schema.Struct({
    type: Schema.Literal("appearanceUpdated"),
    appearance: BrowserExtensionAppearance,
  }),
  Schema.Struct({
    type: Schema.Literal("threadsChanged"),
  }),
]);
export type BrowserExtensionStreamEvent = typeof BrowserExtensionStreamEvent.Type;
