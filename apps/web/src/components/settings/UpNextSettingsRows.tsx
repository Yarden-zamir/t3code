import { UpNextTabs, UpNextThreadKeys } from "@t3tools/contracts/forkUpNext";
import { type ClientSettingsPatch, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { msg, useGT, useMessages } from "gt-react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { UpNextRulesEditor } from "../../upNext/UpNextRulesEditor";
import { useNextKeyLabel } from "../../upNext/upNextParts";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const TABS_LABELS: Record<UpNextTabs, string> = {
  first: msg("This tab first"),
  all: msg("All together"),
  one: msg("One tab at a time"),
};
const KEYS_LABELS: Record<UpNextThreadKeys, string> = {
  sidebar: msg("Rows of the sidebar"),
  upNext: msg("Up next and back"),
};

const update = (patch: ClientSettingsPatch) => void updateClientSettings(patch);

function ChoiceRow<Choice extends string>(props: {
  readonly id: "up-next-tabs" | "up-next-thread-keys";
  readonly value: Choice;
  readonly fallback: Choice;
  readonly choices: ReadonlyArray<Choice>;
  readonly labels: Record<Choice, string>;
  readonly name: string;
  readonly description: string;
  readonly onChange: (value: Choice) => void;
}) {
  const { value, fallback, choices, labels, name, onChange: set } = props;
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  return (
    <SettingsRow
      {...searchableSetting(props.id)}
      description={props.description}
      resetAction={
        value === fallback ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ name }} to default`}
            onClick={() => set(fallback)}
          />
        )
      }
      control={
        <Select value={value} onValueChange={(next) => next !== null && set(next)}>
          <SelectTrigger size="sm" aria-label={name}>
            <SelectValue>{() => m(labels[value])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {choices.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {m(labels[choice])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

/** Fork: Up next, with its choices while it is on. */
export function UpNextSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.upNextEnabled);
  const tabs = useClientSettings((settings) => settings.upNextTabs);
  const threadKeys = useClientSettings((settings) => settings.upNextThreadKeys);
  const ignoresRead = useClientSettings((settings) => settings.upNextIgnoresRead);
  const pinnedFirst = useClientSettings((settings) => settings.upNextPinnedFirst);
  const setPinnedFirst = (upNextPinnedFirst: boolean) => update({ upNextPinnedFirst });
  const setIgnoresRead = (upNextIgnoresRead: boolean) => update({ upNextIgnoresRead });
  const key = useNextKeyLabel() ?? gt`The next key`;
  const setEnabled = (upNextEnabled: boolean) => update({ upNextEnabled });
  return (
    <>
      <SettingsRow
        {...searchableSetting("up-next")}
        description={gt`The sidebar lists the threads that want you first, and the others in groups at the bottom. ${{ key }} goes through them. At the end of the list it stays. Press it again to open a new thread.`}
        resetAction={
          enabled === DEFAULT_CLIENT_SETTINGS.upNextEnabled ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset Up next to default`}
              onClick={() => setEnabled(DEFAULT_CLIENT_SETTINGS.upNextEnabled)}
            />
          )
        }
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => setEnabled(Boolean(checked))}
            aria-label={gt`Up next`}
          />
        }
      />
      {enabled ? (
        <>
          <SettingsRow
            {...searchableSetting("up-next-read")}
            description={gt`Reading a thread does not take it off the list. It stays until you reply, settle, snooze or archive it, so nothing is read or unread. A pinned thread comes up only with news.`}
            resetAction={
              ignoresRead === DEFAULT_CLIENT_SETTINGS.upNextIgnoresRead ? null : (
                <SettingResetButton
                  ariaLabel={gt`Reset ${{ name: gt`Threads wait until you decide` }} to default`}
                  onClick={() => setIgnoresRead(DEFAULT_CLIENT_SETTINGS.upNextIgnoresRead)}
                />
              )
            }
            control={
              <Switch
                checked={ignoresRead}
                onCheckedChange={(checked) => setIgnoresRead(Boolean(checked))}
                aria-label={gt`Threads wait until you decide`}
              />
            }
          />
          <SettingsRow
            {...searchableSetting("up-next-pinned")}
            description={gt`A pinned thread that wants you comes before all others of its tab, also before a question.`}
            resetAction={
              pinnedFirst === DEFAULT_CLIENT_SETTINGS.upNextPinnedFirst ? null : (
                <SettingResetButton
                  ariaLabel={gt`Reset ${{ name: gt`Pinned threads first` }} to default`}
                  onClick={() => setPinnedFirst(DEFAULT_CLIENT_SETTINGS.upNextPinnedFirst)}
                />
              )
            }
            control={
              <Switch
                checked={pinnedFirst}
                onCheckedChange={(checked) => setPinnedFirst(Boolean(checked))}
                aria-label={gt`Pinned threads first`}
              />
            }
          />
          <ChoiceRow
            id="up-next-tabs"
            value={tabs}
            fallback={DEFAULT_CLIENT_SETTINGS.upNextTabs}
            onChange={(upNextTabs) => update({ upNextTabs })}
            choices={UpNextTabs.literals}
            labels={TABS_LABELS}
            name={gt`Tabs in Up next`}
            description={gt`Finish the open sidebar tab first, treat all tabs as one list, or stay in the tab until you press the key again.`}
          />
          <ChoiceRow
            id="up-next-thread-keys"
            value={threadKeys}
            fallback={DEFAULT_CLIENT_SETTINGS.upNextThreadKeys}
            onChange={(upNextThreadKeys) => update({ upNextThreadKeys })}
            choices={UpNextThreadKeys.literals}
            labels={KEYS_LABELS}
            name={gt`Keys for the thread below and above`}
            description={gt`They move through the rows of the sidebar, or go to the next thread of Up next and back.`}
          />
          <SettingsRow
            {...searchableSetting("up-next-rows")}
            description={gt`Which threads are in Up next, and in which order.`}
          >
            <UpNextRulesEditor />
          </SettingsRow>
        </>
      ) : null}
    </>
  );
}
