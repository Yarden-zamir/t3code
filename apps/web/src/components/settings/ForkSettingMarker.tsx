import { T, useGT } from "gt-react";
import { GitForkIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * Fork: where a fork setting renders. `ForkSettingsSlot` provides it from the catalog, so each
 * `SettingsRow` or `SettingsSection` inside shows the marker without its own code. `section`
 * marks the section heading; its rows then skip their own marker.
 */
type ForkSettingMarking = { readonly docsUrl: string | null; readonly level: "row" | "section" };

const ForkSettingContext = createContext<ForkSettingMarking | null>(null);

export function ForkSettingProvider(props: ForkSettingMarking & { readonly children: ReactNode }) {
  const { children, ...marking } = props;
  return <ForkSettingContext value={marking}>{children}</ForkSettingContext>;
}

/** The one look of the fork marker on rows, sections and the settings nav. */
export function ForkSettingMarker({
  docsUrl,
  focusable = true,
}: {
  readonly docsUrl: string | null;
  /** False inside another control, such as a nav button, which takes the focus itself. */
  readonly focusable?: boolean;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            variant="outline"
            size="sm"
            tabIndex={focusable ? 0 : -1}
            aria-label={gt`Added by this fork`}
            data-fork-setting-marker
          />
        }
      >
        <GitForkIcon aria-hidden />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <div className="flex flex-col items-start gap-1 py-0.5">
          <T>
            <span>Added by this fork</span>
          </T>
          {docsUrl === null ? null : (
            <Button
              size="compact"
              variant="outline"
              render={<a href={docsUrl} target="_blank" rel="noreferrer" />}
            >
              <T>Open fork features</T>
            </Button>
          )}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/** The marker of the enclosing fork setting at `level`, or nothing outside a fork setting. */
export function ForkSettingContextMarker({ level }: { readonly level: "row" | "section" }) {
  const marking = use(ForkSettingContext);
  if (marking === null || marking.level !== level) return null;
  return <ForkSettingMarker docsUrl={marking.docsUrl} />;
}
