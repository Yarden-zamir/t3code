import {
  DEFAULT_MOBILE_THREAD_CARD_LAYOUT,
  DEFAULT_THREAD_CARD_LAYOUT,
  knownSlotLayout,
  type MobileThreadCardElement,
  type MobileThreadCardLayout,
  MOBILE_THREAD_CARD_ELEMENTS,
  REQUIRED_THREAD_CARD_ELEMENTS,
  THREAD_CARD_ELEMENTS,
  type ThreadCardElement,
  type ThreadCardLayout,
  type ThreadCardSurface,
} from "@t3tools/contracts/slotLayout";
import {
  ActivityIcon,
  BotIcon,
  BrainIcon,
  CalendarIcon,
  CircleAlertIcon,
  ClockIcon,
  CpuIcon,
  DotIcon,
  FolderIcon,
  GitBranchIcon,
  GitForkIcon,
  ImageIcon,
  LayersIcon,
  ListTodoIcon,
  LockOpenIcon,
  MessageSquareIcon,
  MonitorIcon,
  PinIcon,
  SquarePenIcon,
  TargetIcon,
  TerminalIcon,
  TriangleAlertIcon,
  TypeIcon,
} from "lucide-react";
import { useState } from "react";

import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";

import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { type SlotLayoutElementOption, SlotLayoutBuilder } from "./SlotLayoutBuilder";
import { ThreadCardLayoutPreview } from "./ThreadCardLayoutPreview";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const ELEMENT_OPTIONS: Record<
  ThreadCardElement,
  Omit<SlotLayoutElementOption<ThreadCardElement>, "id">
> = {
  favicon: { label: "Project icon", icon: ImageIcon },
  project: { label: "Project name", icon: FolderIcon },
  branch: { label: "Branch", icon: GitBranchIcon },
  title: { label: "Title", icon: TypeIcon },
  draft: { label: "Unsent draft", icon: SquarePenIcon },
  pin: { label: "Pin", icon: PinIcon },
  status: { label: "Status and actions", icon: ActivityIcon },
  hostPressure: { label: "Heavy agent warning", icon: TriangleAlertIcon },
  terminal: { label: "Terminal", icon: TerminalIcon },
  pullRequest: { label: "Pull request", icon: PullRequestGlyph.pullRequest },
  issues: { label: "Linked issues", icon: IssueGlyph.issue },
  machine: { label: "Machine", icon: MonitorIcon },
  providers: { label: "Provider", icon: CpuIcon },
  model: { label: "Model", icon: BrainIcon },
  access: { label: "Access mode", icon: LockOpenIcon },
  plan: { label: "Plan mode", icon: ListTodoIcon },
  backgroundTasks: { label: "Background tasks", icon: LayersIcon },
  subagents: { label: "Running subagents", icon: BotIcon },
  goal: { label: "Goal", icon: TargetIcon },
  lineage: { label: "Forked from", icon: GitForkIcon },
  limitReset: { label: "Limit reset", icon: ClockIcon },
  error: { label: "Error", icon: CircleAlertIcon },
  unread: { label: "Unread dot", icon: DotIcon },
  age: { label: "Age", icon: CalendarIcon },
  messageCount: { label: "Message count", icon: MessageSquareIcon },
};

const DESKTOP_OPTIONS: ReadonlyArray<SlotLayoutElementOption<ThreadCardElement>> =
  THREAD_CARD_ELEMENTS.map((id) => ({ id, ...ELEMENT_OPTIONS[id] }));

const MOBILE_OPTIONS: ReadonlyArray<SlotLayoutElementOption<MobileThreadCardElement>> =
  MOBILE_THREAD_CARD_ELEMENTS.map((id) => ({ id, ...ELEMENT_OPTIONS[id] }));

export function ThreadCardLayoutSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["threadCardLayouts"]);
  const [surface, setSurface] = useState<ThreadCardSurface>("desktop");
  const layouts = settings.threadCardLayouts;
  const layout = layouts[surface];
  // The builder keeps its draft while the layout object stays the same.
  const desktopLayout =
    layouts.desktop === null ? null : knownSlotLayout(layouts.desktop, THREAD_CARD_ELEMENTS);
  const mobileLayout =
    layouts.mobile === null ? null : knownSlotLayout(layouts.mobile, MOBILE_THREAD_CARD_ELEMENTS);
  const extensionLayout =
    layouts.extension === null ? null : knownSlotLayout(layouts.extension, THREAD_CARD_ELEMENTS);
  const surfaceLabel =
    surface === "desktop"
      ? "desktop and web"
      : surface === "mobile"
        ? "mobile"
        : "browser extension";

  const setDesktop = (next: ThreadCardLayout | null) =>
    updateSettings({ threadCardLayouts: { desktop: next } });
  const setMobile = (next: MobileThreadCardLayout | null) =>
    updateSettings({ threadCardLayouts: { mobile: next } });
  const setExtension = (next: ThreadCardLayout | null) =>
    updateSettings({ threadCardLayouts: { extension: next } });
  const resetSurface = () => {
    if (surface === "desktop") setDesktop(null);
    else if (surface === "mobile") setMobile(null);
    else setExtension(null);
  };

  return (
    <>
      <div className="px-4 pt-3">
        <ToggleGroup
          aria-label="Card surface"
          variant="segmented"
          value={[surface]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "desktop" || value === "mobile" || value === "extension") {
              setSurface(value);
            }
          }}
        >
          <Toggle value="desktop">Desktop & web</Toggle>
          <Toggle value="mobile">Mobile</Toggle>
          <Toggle value="extension">Browser extension</Toggle>
        </ToggleGroup>
      </div>
      <SettingsRow
        {...searchableSetting("thread-card-layout")}
        serverScoped
        settingKeys={["threadCardLayouts"]}
        description={
          surface === "extension"
            ? "Arrange the thread cards the browser extension shows on GitHub and Jira. Off, they match the desktop and web card."
            : `Arrange the ${surfaceLabel} thread card yourself. Every server you connect to gets the same layout.`
        }
        resetAction={
          mixed || layout !== null ? (
            <SettingResetButton
              ariaLabel={`Reset ${surfaceLabel} card layout to default`}
              onClick={resetSurface}
            />
          ) : null
        }
        control={
          <ScopedSwitch
            settingKeys={["threadCardLayouts"]}
            checked={layout !== null}
            onCheckedChange={(checked) => {
              if (surface === "desktop") setDesktop(checked ? DEFAULT_THREAD_CARD_LAYOUT : null);
              else if (surface === "mobile") {
                setMobile(checked ? DEFAULT_MOBILE_THREAD_CARD_LAYOUT : null);
              } else {
                // Starts from the card the extension shows today: the desktop one.
                setExtension(checked ? (desktopLayout ?? DEFAULT_THREAD_CARD_LAYOUT) : null);
              }
            }}
            aria-label={`Custom ${surfaceLabel} card layout`}
          />
        }
      >
        {surface === "desktop" && desktopLayout !== null ? (
          <div className="flex flex-col gap-3 pt-3">
            <SlotLayoutBuilder
              layout={desktopLayout}
              elements={DESKTOP_OPTIONS}
              required={REQUIRED_THREAD_CARD_ELEMENTS}
              onChange={setDesktop}
              renderPreview={(layout) => (
                <ThreadCardLayoutPreview layout={layout} surface="desktop" />
              )}
            />
          </div>
        ) : null}
        {surface === "extension" && extensionLayout !== null ? (
          <div className="flex flex-col gap-3 pt-3">
            <SlotLayoutBuilder
              layout={extensionLayout}
              elements={DESKTOP_OPTIONS}
              required={REQUIRED_THREAD_CARD_ELEMENTS}
              onChange={setExtension}
              renderPreview={(layout) => (
                <ThreadCardLayoutPreview layout={layout} surface="desktop" />
              )}
            />
          </div>
        ) : null}
        {surface === "mobile" && mobileLayout !== null ? (
          <div className="flex flex-col gap-3 pt-3">
            <SlotLayoutBuilder
              layout={mobileLayout}
              elements={MOBILE_OPTIONS}
              required={REQUIRED_THREAD_CARD_ELEMENTS}
              onChange={setMobile}
              renderPreview={(layout) => (
                <ThreadCardLayoutPreview layout={layout} surface="mobile" />
              )}
            />
          </div>
        ) : null}
      </SettingsRow>
    </>
  );
}
