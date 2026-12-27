import {
  providerInstanceImageIconSrc,
  type ProviderInstanceCustomIcon,
  type ProviderInstanceImageIcon,
} from "@t3tools/contracts/projectIcon";
import { Image } from "expo-image";
import { useMemo } from "react";
import { SvgXml } from "react-native-svg";

import { ChosenIconView } from "./ProjectFavicon";

/** Fork: React Native Image draws no SVG, so an SVG icon goes through SvgXml. */
function ProviderImageIconView(props: {
  readonly icon: ProviderInstanceImageIcon;
  readonly size: number;
}) {
  const { mimeType, data } = props.icon;
  const xml = useMemo(
    () =>
      mimeType === "image/svg+xml"
        ? new TextDecoder().decode(Uint8Array.from(atob(data), (char) => char.charCodeAt(0)))
        : null,
    [mimeType, data],
  );
  if (xml !== null) return <SvgXml xml={xml} width={props.size} height={props.size} />;
  return (
    <Image
      source={{ uri: providerInstanceImageIconSrc(props.icon) }}
      style={{ width: props.size, height: props.size }}
      contentFit="contain"
    />
  );
}

/** Fork: the chosen icon of a provider instance or of its kind. */
export function ForkProviderCustomIcon(props: {
  readonly icon: ProviderInstanceCustomIcon;
  readonly title: string;
  readonly size: number;
}) {
  return props.icon.kind === "image" ? (
    <ProviderImageIconView icon={props.icon} size={props.size} />
  ) : (
    <ChosenIconView icon={props.icon} title={props.title} size={props.size} />
  );
}
