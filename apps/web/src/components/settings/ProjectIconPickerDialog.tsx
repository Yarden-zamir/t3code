import { deriveProjectIdentity } from "../../projectIdentity";
import { ProjectMonogram } from "../ProjectMonogram";
import {
  PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES,
  PROVIDER_INSTANCE_IMAGE_ICON_MIME_TYPES,
  providerInstanceImageIconSrc,
  type ProjectIconColor,
  type ProjectIconOverride,
  type ProviderInstanceCustomIcon,
  type ProviderInstanceImageIcon,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { createElement, type ReactNode, useState } from "react";
import {
  filterProjectIconNames,
  firstEmoji,
  isValidProjectMonogram,
  PROJECT_EMOJIS,
  PROJECT_ICON_COLORS,
  projectIconColorClassName,
} from "../../projectIconOptions";
import { cn } from "~/lib/utils";
import { lucideIconByName } from "../../lib/lucideIconByName";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const DEFAULT_ICON = "folder-code";

function PickerIcon({ name }: { name: string }) {
  const icon = lucideIconByName(name);
  return icon ? createElement(icon, { className: "size-5" }) : null;
}

function iconLabel(name: string): string {
  return name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

type PickerTarget =
  | {
      readonly current: ProjectIconOverride | null;
      readonly onSelect: (icon: ProjectIconOverride) => void;
      readonly allowImage?: false;
    }
  | {
      /** Fork: provider instances also take a small image. */
      readonly current: ProviderInstanceCustomIcon | null;
      readonly onSelect: (icon: ProviderInstanceCustomIcon) => void;
      readonly allowImage: true;
    };

const isImageMimeType = (type: string): type is ProviderInstanceImageIcon["mimeType"] =>
  (PROVIDER_INSTANCE_IMAGE_ICON_MIME_TYPES as ReadonlyArray<string>).includes(type);

const IMAGE_MAX_KB = PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES / 1024;
type ImageReadError = "type" | "size" | "read";

const readImageIcon = (file: File): Promise<ProviderInstanceImageIcon | ImageReadError> => {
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

export function ProjectIconPickerDialog({
  projectName,
  title,
  open,
  onOpenChange,
  ...target
}: PickerTarget & {
  readonly projectName: string;
  /** Fork: provider instances reuse this picker for their icon. */
  readonly title?: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="w-full sm:w-[32rem]">
        {/* The popup mounts per open, so the draft below starts from `current` each time. */}
        <ProjectIconPickerBody
          target={target}
          projectName={projectName}
          title={title}
          onClose={() => onOpenChange(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}

function ProjectIconPickerBody({
  target,
  projectName,
  title,
  onClose,
}: {
  readonly target: PickerTarget;
  readonly projectName: string;
  readonly title: ReactNode | undefined;
  readonly onClose: () => void;
}) {
  const current = target.current;
  const gt = useGT();
  const m = useMessages();
  const automatic = deriveProjectIdentity(projectName);
  const [mode, setMode] = useState<ProviderInstanceCustomIcon["kind"]>(current?.kind ?? "lucide");
  const [iconName, setIconName] = useState<string>(
    current?.kind === "lucide" ? current.name : DEFAULT_ICON,
  );
  const [color, setColor] = useState<ProjectIconColor>(
    current?.kind === "lucide" || current?.kind === "monogram" ? current.color : automatic.color,
  );
  const [letters, setLetters] = useState(
    current?.kind === "monogram" ? current.text : automatic.monogram,
  );
  const [emoji, setEmoji] = useState(current?.kind === "emoji" ? current.emoji : "💻");
  const [query, setQuery] = useState("");
  const [customEmoji, setCustomEmoji] = useState(
    current?.kind === "emoji" && !PROJECT_EMOJIS.some((option) => option.emoji === current.emoji)
      ? current.emoji
      : "",
  );
  const [image, setImage] = useState(current?.kind === "image" ? current : null);
  const [imageError, setImageError] = useState<ImageReadError | null>(null);
  const imageErrorText =
    imageError === "type"
      ? gt`Choose an SVG, PNG or WebP file.`
      : imageError === "size"
        ? gt`The image is larger than ${{ size: IMAGE_MAX_KB }} KB.`
        : imageError === "read"
          ? gt`The file could not be read.`
          : null;

  const savedIcon = current?.kind === "lucide" ? current.name : null;
  const matches = filterProjectIconNames(query);
  const pinnedIcons = query.trim()
    ? []
    : [...new Set([iconName, savedIcon])].filter(
        (name): name is string => name !== null && !matches.includes(name),
      );
  const icons = [...pinnedIcons, ...matches];
  const selectedColorClassName = projectIconColorClassName(color);
  const monogram = letters.normalize("NFKC").trim().toUpperCase();
  const validMonogram = isValidProjectMonogram(monogram);
  const customEmojiEntered = customEmoji.trim() !== "";
  const invalidCustomEmoji = customEmojiEntered && firstEmoji(customEmoji) === null;
  const emojiChosen = customEmojiEntered
    ? !invalidCustomEmoji
    : PROJECT_EMOJIS.some((option) => option.emoji === emoji);
  const canSave =
    mode === "monogram"
      ? validMonogram
      : mode === "image"
        ? image !== null
        : mode !== "emoji" || emojiChosen;
  const save = () => {
    if (!canSave) return;
    const icon: ProjectIconOverride =
      mode === "monogram"
        ? { kind: "monogram", text: monogram, color }
        : mode === "lucide"
          ? { kind: "lucide", name: iconName, color }
          : { kind: "emoji", emoji };
    if (!target.allowImage) target.onSelect(icon);
    else target.onSelect(mode === "image" && image ? image : icon);
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title ?? <T>Choose project icon</T>}</DialogTitle>
        <DialogDescription>
          {target.allowImage ? (
            <T>Choose an icon, emoji, monogram, or image.</T>
          ) : (
            <T>Choose an icon, emoji, or monogram.</T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel className="flex min-h-0 flex-col">
        <ToggleGroup
          aria-label={gt`Icon type`}
          variant="segmented"
          value={[mode]}
          onValueChange={(next) => {
            const value = next[0];
            if (
              value === "lucide" ||
              value === "emoji" ||
              value === "monogram" ||
              (value === "image" && target.allowImage)
            )
              setMode(value);
          }}
        >
          <Toggle value="lucide">
            <T>Icons</T>
          </Toggle>
          <Toggle value="emoji">
            <T>Emoji</T>
          </Toggle>
          <Toggle value="monogram">
            <T>Monogram</T>
          </Toggle>
          {target.allowImage ? (
            <Toggle value="image">
              <T>Image</T>
            </Toggle>
          ) : null}
        </ToggleGroup>

        {mode === "lucide" || mode === "monogram" ? (
          <div>
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              <T>Color</T>
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt`Icon color`}>
              {PROJECT_ICON_COLORS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-label={m(option.label)}
                  aria-pressed={color === option.value}
                  className={cn(
                    "flex size-6 items-center justify-center rounded-full border border-transparent outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    color === option.value && "border-foreground/64",
                  )}
                  onClick={() => setColor(option.value)}
                >
                  <span className={cn("size-4 rounded-full", option.swatchClassName)} />
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {mode === "lucide" ? (
          <>
            {/* Native search inputs clear on Escape even during IME composition. */}
            <Input
              type="text"
              role="searchbox"
              value={query}
              aria-label={gt`Search Lucide icons`}
              placeholder={gt`Search all Lucide icons`}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (
                  event.key !== "Escape" ||
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229
                )
                  return;
                if (!query && !event.repeat) return;
                event.stopPropagation();
                setQuery("");
              }}
            />
            {/* A fixed height keeps the centered dialog still as results change; the wrapper
                sizes it because ScrollArea's own `size-full` beats a height class. */}
            <div className="h-64">
              <ScrollArea scrollFade>
                {icons.length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    <T>No icons found.</T>
                  </p>
                ) : (
                  <div className="grid grid-cols-8 gap-1 p-0.5 sm:grid-cols-10">
                    {icons.map((name) => (
                      <button
                        key={name}
                        type="button"
                        aria-label={iconLabel(name)}
                        aria-pressed={iconName === name}
                        className={cn(
                          "flex aspect-square items-center justify-center rounded-md border border-transparent outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:outline-solid forced-colors:aria-pressed:-outline-offset-2 forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-dashed forced-colors:focus-visible:-outline-offset-2 forced-colors:aria-pressed:focus-visible:outline-4 forced-colors:aria-pressed:focus-visible:outline-double forced-colors:aria-pressed:focus-visible:-outline-offset-4",
                          iconName === name && "border-border bg-accent",
                          selectedColorClassName,
                        )}
                        onClick={() => setIconName(name)}
                      >
                        <PickerIcon name={name} />
                      </button>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </div>
          </>
        ) : mode === "monogram" ? (
          <div className="flex items-center gap-4 py-2">
            <ProjectMonogram
              text={validMonogram ? monogram : automatic.monogram}
              color={color}
              className="size-12"
            />
            <div className="flex-1 space-y-2">
              <label htmlFor="project-monogram" className="text-sm font-medium">
                <T>Letters</T>
              </label>
              <Input
                id="project-monogram"
                value={letters}
                onChange={(event) => setLetters(event.currentTarget.value)}
                aria-describedby="project-monogram-hint"
                aria-invalid={!validMonogram}
                autoComplete="off"
              />
              <p id="project-monogram-hint" className="text-xs text-muted-foreground">
                <T>One or two letters or numbers.</T>
              </p>
            </div>
          </div>
        ) : mode === "image" ? (
          <div className="flex items-center gap-4 py-2">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-md border border-border">
              {image ? (
                <img
                  alt={gt`Image preview`}
                  src={providerInstanceImageIconSrc(image)}
                  className="size-8 object-contain"
                />
              ) : null}
            </div>
            <div className="flex-1 space-y-2">
              <label htmlFor="provider-icon-image" className="text-sm font-medium">
                <T>Image file</T>
              </label>
              <Input
                id="provider-icon-image"
                type="file"
                accept={PROVIDER_INSTANCE_IMAGE_ICON_MIME_TYPES.join(",")}
                aria-describedby="provider-icon-image-hint"
                aria-invalid={imageError !== null}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  if (!file) return;
                  void readImageIcon(file).then((result) => {
                    if (typeof result === "string") setImageError(result);
                    else {
                      setImage(result);
                      setImageError(null);
                    }
                  });
                }}
              />
              <p
                id="provider-icon-image-hint"
                className={cn("text-xs", imageError ? "text-destructive" : "text-muted-foreground")}
              >
                {imageErrorText ?? gt`SVG, PNG or WebP, up to ${{ size: IMAGE_MAX_KB }} KB.`}
              </p>
            </div>
          </div>
        ) : (
          <>
            <ScrollArea scrollFade className="max-h-64">
              <div className="grid grid-cols-8 gap-1 p-0.5 sm:grid-cols-10">
                {PROJECT_EMOJIS.map((option) => (
                  <button
                    key={option.emoji}
                    type="button"
                    aria-label={m(option.label)}
                    aria-pressed={emoji === option.emoji}
                    className={cn(
                      "flex aspect-square items-center justify-center rounded-md border border-transparent text-xl outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:outline-solid forced-colors:aria-pressed:-outline-offset-2 forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-dashed forced-colors:focus-visible:-outline-offset-2 forced-colors:aria-pressed:focus-visible:outline-4 forced-colors:aria-pressed:focus-visible:outline-double forced-colors:aria-pressed:focus-visible:-outline-offset-4",
                      emoji === option.emoji && "border-border bg-accent",
                    )}
                    onClick={() => {
                      setEmoji(option.emoji);
                      setCustomEmoji("");
                    }}
                  >
                    {option.emoji}
                  </button>
                ))}
              </div>
            </ScrollArea>
            <div>
              <div className="mb-2 text-xs font-medium text-muted-foreground">
                <T>Or paste any emoji</T>
              </div>
              <Input
                value={customEmoji}
                aria-label={gt`Custom emoji`}
                placeholder={gt`Paste an emoji`}
                aria-invalid={invalidCustomEmoji}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setCustomEmoji(value);
                  const nextEmoji = firstEmoji(value);
                  if (nextEmoji) setEmoji(nextEmoji);
                }}
              />
            </div>
          </>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button onClick={save} disabled={!canSave}>
          <T>Save icon</T>
        </Button>
      </DialogFooter>
    </>
  );
}
