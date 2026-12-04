import Constants from "expo-constants";
import { Platform } from "react-native";
import { supportsAndroidAgentNotifications } from "./androidNotifications";

export function supportsAgentAwarenessPush() {
  return Platform.OS === "android"
    ? supportsAndroidAgentNotifications()
    : Platform.OS === "ios" && Constants.expoConfig?.extra?.iosPersonalTeamBuild !== true;
}

/** Fork: true in the fork APK build (`scripts/fork-android-apk.sh`) with the native module. */
export function isForkApk(): boolean {
  return (
    Platform.OS === "android" &&
    Constants.expoConfig?.extra?.forkApk === true &&
    supportsAndroidAgentNotifications()
  );
}
