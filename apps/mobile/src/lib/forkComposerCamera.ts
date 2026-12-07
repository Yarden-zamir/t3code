import type * as ImagePicker from "expo-image-picker";

/**
 * `imagePicker` with its library launcher replaced by one photo from the camera, so the upstream
 * picker code runs unchanged. Photos only, because the app asks for no microphone access. A
 * refused permission throws, so the picker shows it like any other picker error.
 */
export function withCameraLauncher<
  Picker extends Pick<
    typeof ImagePicker,
    "launchImageLibraryAsync" | "launchCameraAsync" | "requestCameraPermissionsAsync"
  >,
>(imagePicker: Picker): Picker {
  return {
    ...imagePicker,
    launchImageLibraryAsync: async () => {
      const permission = await imagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        throw new Error("Camera access is off. Turn it on in the system settings of T3 Code.");
      }
      return imagePicker.launchCameraAsync({ mediaTypes: ["images"], base64: false, quality: 1 });
    },
  };
}
