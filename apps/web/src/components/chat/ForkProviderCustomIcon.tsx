import {
  providerInstanceImageIconSrc,
  type ProviderInstanceCustomIcon,
} from "@t3tools/contracts/projectIcon";

import { cn } from "~/lib/utils";
import { ProjectIconView } from "../ProjectFavicon";

/**
 * Fork: the icon a provider instance chose in its settings. It replaces the driver logo and the
 * initials badge. The middle span takes the caller's icon size; the icon keeps its own color.
 */
export function ForkProviderCustomIcon(props: {
  readonly icon: ProviderInstanceCustomIcon;
  readonly compact: boolean;
  readonly className?: string | undefined;
  readonly iconClassName?: string | undefined;
}) {
  return (
    <span
      className={cn(
        "relative isolate z-30 inline-flex shrink-0 items-center justify-center",
        props.className,
      )}
    >
      <span
        className={cn(
          "inline-flex size-5 shrink-0",
          props.compact && "size-3.5",
          props.iconClassName,
        )}
      >
        {props.icon.kind === "image" ? (
          // An SVG in <img> runs no scripts.
          <img
            alt=""
            src={providerInstanceImageIconSrc(props.icon)}
            className="size-full object-contain"
            draggable={false}
          />
        ) : (
          <ProjectIconView icon={props.icon} className="size-full" />
        )}
      </span>
    </span>
  );
}
