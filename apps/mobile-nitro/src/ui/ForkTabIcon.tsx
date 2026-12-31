import {
  isSidebarTabIconId,
  SIDEBAR_TAB_ICONS,
} from "@t3tools/client-runtime/fork/sidebarTabIcons";
import { groupIconSvg } from "@t3tools/client-runtime/thread-group-editor";
import { type ColorValue, Image, View } from "nitro-ui-renderer";

import { Icon } from "./Icon.tsx";
import { svgImageLoaderFor } from "./RemoteImage.tsx";

/** Fork: the icon of a sidebar tab. Without a choice, or for an unknown one, it is a dot. */
export function ForkTabIcon(props: {
  readonly icon: string | undefined;
  readonly size: number;
  readonly color: ColorValue;
}) {
  const { icon, size, color } = props;
  if (icon === "none") return null;
  const name = icon !== undefined && isSidebarTabIconId(icon) ? SIDEBAR_TAB_ICONS[icon] : null;
  if (name === null) {
    return (
      <View layout={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <Icon name="circle.fill" size={Math.round(size / 2)} color={color} />
      </View>
    );
  }
  const svg = groupIconSvg({ kind: "lucide", name, color: "gray" });
  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  return (
    <Image
      image={svgImageLoaderFor(url, size * 3)}
      layout={{ width: size, height: size }}
      style={{ tintColor: color }}
    />
  );
}
