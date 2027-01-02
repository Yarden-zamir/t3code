import type { ComponentProps } from "react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

export type ProviderStackEntry = Pick<
  ComponentProps<typeof ProviderInstanceIcon>,
  | "driverKind"
  | "displayName"
  | "accentColor"
  | "acpRegistryAgentId"
  | "acpRegistryIconUrl"
  | "customIcon"
> & { readonly initials?: string | undefined };

/** Fork: a thread's providers, oldest first, with the current one last and in full color. */
export function ProviderStackIcons(props: {
  readonly entries: ReadonlyArray<ProviderStackEntry & { readonly key: string }>;
  readonly showCurrentBadge: boolean;
}) {
  const current = props.entries.at(-1);
  if (current === undefined) return null;
  const currentIcon = (
    <ProviderInstanceIcon
      driverKind={current.driverKind}
      displayName={current.displayName}
      accentColor={current.accentColor}
      acpRegistryAgentId={current.acpRegistryAgentId}
      acpRegistryIconUrl={current.acpRegistryIconUrl}
      customIcon={current.customIcon}
      showBadge={props.showCurrentBadge}
      badgeText={current.initials}
      size="compact"
      iconClassName="opacity-60"
    />
  );
  if (props.entries.length === 1) {
    return <span className="inline-flex shrink-0 items-center">{currentIcon}</span>;
  }
  return (
    <span className="inline-flex shrink-0 items-center">
      {props.entries.slice(0, -1).map((entry) => (
        <ProviderInstanceIcon
          key={entry.key}
          // The next icon overlaps this one. The mask cuts a circle around that icon's whole box
          // out of it, in rem so the cut follows the interface font size.
          className="-mr-1.5 [mask-image:radial-gradient(circle_at_0.78125rem_50%,transparent_0.5625rem,black_0.59375rem)]"
          driverKind={entry.driverKind}
          displayName={entry.displayName}
          acpRegistryAgentId={entry.acpRegistryAgentId}
          acpRegistryIconUrl={entry.acpRegistryIconUrl}
          customIcon={entry.customIcon}
          iconClassName="size-3 opacity-35 grayscale"
        />
      ))}
      {currentIcon}
    </span>
  );
}
