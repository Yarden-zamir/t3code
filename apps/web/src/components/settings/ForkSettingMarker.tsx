import { useLocation } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { GitForkIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  FORK_FEATURES_DOC_URL,
  forkSettingGroupDocsUrl,
  forkSettingGroups,
} from "./forkSettingsCatalog";
import { FORK_SEARCH_ITEMS, SECTION_LABELS as FORK_SETTINGS_PAGES } from "./forkSettingsSearch";

/**
 * Fork: a row shows the marker when its search id is a fork search item. Sections of a fork
 * slot and of a fork-only page show it instead of their rows.
 */
const FORK_ROW_DOCS: ReadonlyMap<string, string | null> = new Map(
  FORK_SEARCH_ITEMS.map((item) => {
    const group = forkSettingGroups.find((candidate) =>
      candidate.entries.some((entry) => entry.ids.some((id) => id === item.id)),
    );
    return [item.id, group === undefined ? null : forkSettingGroupDocsUrl(group)] as const;
  }),
);

/** The docs link of the enclosing fork section; undefined outside one. */
const ForkSectionContext = createContext<string | null | undefined>(undefined);

export function ForkSectionProvider(props: {
  readonly docsUrl: string | null;
  readonly children: ReactNode;
}) {
  return <ForkSectionContext value={props.docsUrl}>{props.children}</ForkSectionContext>;
}

function useOnForkPage(): boolean {
  return useLocation({
    select: (location) => Object.hasOwn(FORK_SETTINGS_PAGES, location.pathname),
  });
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

export function ForkSectionMarker() {
  const sectionDocs = use(ForkSectionContext);
  const onForkPage = useOnForkPage();
  if (sectionDocs !== undefined) return <ForkSettingMarker docsUrl={sectionDocs} />;
  return onForkPage ? <ForkSettingMarker docsUrl={FORK_FEATURES_DOC_URL} /> : null;
}

export function ForkRowMarker({ id }: { readonly id: string | undefined }) {
  const inForkSection = use(ForkSectionContext) !== undefined;
  const onForkPage = useOnForkPage();
  if (inForkSection || onForkPage || id === undefined || !FORK_ROW_DOCS.has(id)) return null;
  return <ForkSettingMarker docsUrl={FORK_ROW_DOCS.get(id) ?? null} />;
}
