import {
  providerInstanceImageIconSrc,
  type ProviderInstanceCustomIcon,
} from "@t3tools/contracts/projectIcon";
import { Image } from "nitro-ui-renderer";

import { ProjectIconView } from "../../ui/ProjectFavicon.tsx";
import { imageLoaderFor, svgImageLoaderFor } from "../../ui/RemoteImage.tsx";

/** Fork: the chosen icon of a provider instance or of its kind, as apps/mobile shows it. */
export function ForkProviderCustomIcon(props: {
  readonly icon: ProviderInstanceCustomIcon;
  readonly title: string;
  readonly size: number;
  readonly opacity?: number | undefined;
}) {
  const { icon, title, size, opacity } = props;
  if (icon.kind !== "image") {
    return <ProjectIconView icon={icon} title={title} size={size} opacity={opacity ?? 1} />;
  }
  const url = providerInstanceImageIconSrc(icon);
  return (
    <Image
      image={
        icon.mimeType === "image/svg+xml"
          ? svgImageLoaderFor(url, Math.max(48, Math.round(size * 3)))
          : imageLoaderFor(url)
      }
      resizeMode="contain"
      layout={{ width: size, height: size }}
      style={{ opacity: opacity ?? 1 }}
    />
  );
}
