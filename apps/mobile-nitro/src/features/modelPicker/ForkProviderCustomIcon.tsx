import {
  providerInstanceImageIconSrc,
  type ProviderInstanceCustomIcon,
} from "@t3tools/contracts/projectIcon";
import { Image } from "nitro-ui-renderer";

import { ProjectGlyph } from "../../ui/ProjectFavicon.tsx";
import { imageLoaderFor, svgImageLoaderFor } from "../../ui/RemoteImage.tsx";

/** Fork: the chosen icon of a provider instance or of its kind, as apps/mobile shows it. */
export function ForkProviderCustomIcon(props: {
  readonly icon: ProviderInstanceCustomIcon;
  readonly title: string;
  readonly size: number;
  readonly opacity?: number | undefined;
}) {
  const { icon, title, size, opacity = 1 } = props;
  const center = "center" as const;
  const layout = { width: size, height: size, justifyContent: center, alignItems: center };
  if (icon.kind !== "image") {
    return <ProjectGlyph {...{ icon, title, size, opacity, layout }} />;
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
      layout={layout}
      style={{ opacity }}
    />
  );
}
