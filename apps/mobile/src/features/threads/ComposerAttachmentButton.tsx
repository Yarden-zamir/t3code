import type { MenuAction } from "@react-native-menu/menu";
import { msg, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { useComposerCamera } from "./ComposerCamera";
import { useComposerCameraEnabled } from "./forkComposerCamera";

const CAMERA_MENU_ACTION: MenuAction = { id: "camera", title: msg("Take Photo"), image: "camera" };
const PHOTOS_MENU_ACTION: MenuAction = {
  id: "photos",
  title: msg("Photo Library"),
  image: "photo",
};
const FILES_MENU_ACTION: MenuAction = { id: "files", title: msg("Choose Files"), image: "folder" };

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly supportsFiles?: boolean;
  readonly children?: ReactNode;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  // Fork: "Take Photo" only while `mobileComposerCamera` is on (forkComposerCamera.ts).
  const cameraEnabled = useComposerCameraEnabled();
  const { camera, captureMedia } = useComposerCamera();
  const supportsFiles = props.supportsFiles === true && props.onPickFiles !== undefined;
  const label = props.children ? gt`Add image` : gt`Add attachment`;
  const button = props.children ?? (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={props.disabled}
      onPress={supportsFiles || cameraEnabled ? undefined : () => void props.onPickMedia("library")}
    >
      <SymbolView
        name="plus"
        size={Math.round((props.size === "large" ? 26 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );

  const actions = [
    ...(cameraEnabled ? [CAMERA_MENU_ACTION] : []),
    PHOTOS_MENU_ACTION,
    ...(supportsFiles ? [FILES_MENU_ACTION] : []),
  ];

  return (
    <>
      {camera}
      {props.disabled || (actions.length === 1 && !props.children) ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={actions.map((action) => ({
            ...action,
            title: m(
              action.id === "camera" && props.supportsFiles
                ? msg("Take Photo or Video")
                : action.title,
            ),
          }))}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "camera") {
              void props.onPickMedia({ captureMedia });
            } else if (nativeEvent.event === "photos") {
              void props.onPickMedia("library");
            } else if (nativeEvent.event === "files") {
              void props.onPickFiles?.();
            }
          }}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
