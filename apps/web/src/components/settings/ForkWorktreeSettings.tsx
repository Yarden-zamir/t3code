import { ScopedSwitch } from "./ScopedSwitch";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { ScopedSettingReset, ScopedSwitchRow } from "./ForkSwitchRow";

export function RestoreWorktreesSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="restoreWorktreesOnResume"
      id="restore-worktrees-on-resume"
      description="Recreate a missing worktree and run setup before the next turn. A deleted branch returns from origin; an existing branch is never reset. Cleanup removes unused branches without new commits."
      resetLabel="Reset restore worktrees on resume to default"
    />
  );
}

const ARTIFACTS_DEFAULT_DAYS = 14;

export function WorktreeArtifactSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["worktreeArtifactsAfterDays"]);
  const days = settings.worktreeArtifactsAfterDays;
  return (
    <SettingsRow
      {...searchableSetting("worktree-artifact-eviction")}
      serverScoped
      settingKeys={["worktreeArtifactsAfterDays"]}
      resetAction={
        <ScopedSettingReset
          setting="worktreeArtifactsAfterDays"
          label="Reset evict worktree artifacts to default"
        />
      }
      description="Delete ignored build outputs and dependencies of worktrees inactive this many days, or settled a minute. Skips shared or busy worktrees and projects without setup. Setup restores them later."
      control={
        <span className="flex items-center gap-2">
          {days !== null && !mixed ? (
            <Input
              key={days}
              size="sm"
              className="w-20"
              type="number"
              min={1}
              max={3650}
              defaultValue={days}
              aria-label="Artifact eviction inactivity days"
              onBlur={(event) => {
                const value = Number(event.target.value);
                if (Number.isInteger(value) && value >= 1 && value <= 3650)
                  update({ worktreeArtifactsAfterDays: value });
              }}
            />
          ) : null}
          <ScopedSwitch
            settingKeys={["worktreeArtifactsAfterDays"]}
            checked={days !== null}
            onCheckedChange={(checked) =>
              update({ worktreeArtifactsAfterDays: checked ? ARTIFACTS_DEFAULT_DAYS : null })
            }
            aria-label="Evict worktree artifacts"
          />
        </span>
      }
    />
  );
}
