import {
  PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES,
  PROVIDER_INSTANCE_IMAGE_ICON_MIME_TYPES,
  type ProviderInstanceImageIcon,
} from "@t3tools/contracts/projectIcon";

const isImageMimeType = (type: string): type is ProviderInstanceImageIcon["mimeType"] =>
  (PROVIDER_INSTANCE_IMAGE_ICON_MIME_TYPES as ReadonlyArray<string>).includes(type);

export const IMAGE_MAX_KB = PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES / 1024;
export type ImageReadError = "type" | "size" | "read";

/** Fork: reads an image file into the settings value of a provider icon. */
export const readImageIcon = (file: File): Promise<ProviderInstanceImageIcon | ImageReadError> => {
  const mimeType = file.type;
  if (!isImageMimeType(mimeType)) return Promise.resolve("type");
  if (file.size > PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES) return Promise.resolve("size");
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const url = String(reader.result);
      resolve({ kind: "image", mimeType, data: url.slice(url.indexOf(",") + 1) });
    });
    reader.addEventListener("error", () => resolve("read"));
    reader.readAsDataURL(file);
  });
};
