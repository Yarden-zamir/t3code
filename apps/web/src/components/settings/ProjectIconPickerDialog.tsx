import { deriveProjectIdentity } from "../../projectIdentity";
import { textDirection } from "~/textDirection";
import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts/project";
import { T, useGT, useMessages } from "gt-react";
import { SearchIcon } from "lucide-react";
import { createElement, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  PROVIDER_INSTANCE_IMAGE_ICON_MAX_BYTES,
  PROVIDER_INSTANCE_IMAGE_ICON_MIME_TYPES,
  providerInstanceImageIconSrc,
  type ProviderInstanceCustomIcon,
  type ProviderInstanceImageIcon,
} from "@t3tools/contracts/projectIcon";
import {
  filterProjectIconNames,
  firstEmoji,
  isValidProjectMonogram,
  PROJECT_EMOJI_CATEGORIES,
  PROJECT_EMOJIS,
  PROJECT_ICON_CATEGORIES,
  PROJECT_ICON_COLORS,
  projectIconColorClassName,
} from "../../projectIconOptions";
import { cn } from "~/lib/utils";
import { lucideIconByName } from "../../lib/lucideIconByName";
import { ProjectIconGlyph } from "../ProjectFavicon";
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
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { ScrollArea } from "../ui/scroll-area";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const DEFAULT_ICON = "folder-code";
const OPTION_CLASS_NAME =
  "flex size-9 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:outline-solid forced-colors:aria-pressed:-outline-offset-2 forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-dashed forced-colors:focus-visible:-outline-offset-2 forced-colors:aria-pressed:focus-visible:outline-4 forced-colors:aria-pressed:focus-visible:outline-double forced-colors:aria-pressed:focus-visible:-outline-offset-4";
const SELECTED_OPTION_CLASS_NAME = "bg-accent ring-1 ring-inset ring-border";
const GRID_CLASS_NAME = "grid grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-0.5";

export interface ProjectIconDraft {
  readonly mode: ProjectIconOverride["kind"];
  readonly iconName: string;
  readonly color: ProjectIconColor;
  readonly letters: string;
  readonly emoji: string;
}

export function initialProjectIconDraft(
  current: ProjectIconOverride | null | undefined,
  name: string,
): ProjectIconDraft {
  const automatic = deriveProjectIdentity(name);
  return {
    mode: current?.kind ?? "lucide",
    iconName: current?.kind === "lucide" ? current.name : DEFAULT_ICON,
    color: current && current.kind !== "emoji" ? current.color : automatic.color,
    letters: current?.kind === "monogram" ? current.text : automatic.monogram,
    emoji: current?.kind === "emoji" ? current.emoji : "💻",
  };
}

/** Null when the monogram letters or the emoji are not valid yet. */
export function projectIconFromDraft(draft: ProjectIconDraft): ProjectIconOverride | null {
  if (draft.mode === "lucide") return { kind: "lucide", name: draft.iconName, color: draft.color };
  if (draft.mode === "emoji") {
    const emoji = firstEmoji(draft.emoji);
    return emoji ? { kind: "emoji", emoji } : null;
  }
  const text = draft.letters.normalize("NFKC").trim().toUpperCase();
  return isValidProjectMonogram(text) ? { kind: "monogram", text, color: draft.color } : null;
}

function PickerIcon({ name }: { name: string }) {
  const icon = lucideIconByName(name);
  return icon ? createElement(icon, { className: "size-4.5" }) : null;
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

/** Fork: the Image mode of the picker, for provider instance icons. */
interface PickerImageMode {
  readonly active: boolean;
  readonly onActiveChange: (active: boolean) => void;
  readonly pane: ReactNode;
}

function PickerSectionLabel({ children }: { children: ReactNode }) {
  return <div className="mb-1.5 text-xs font-medium text-muted-foreground">{children}</div>;
}

function IconGrid({
  names,
  selected,
  colorClassName,
  onSelect,
}: {
  readonly names: ReadonlyArray<string>;
  readonly selected: string;
  readonly colorClassName: string;
  readonly onSelect: (name: string) => void;
}) {
  return (
    <div className={GRID_CLASS_NAME}>
      {names.map((name) => (
        <button
          key={name}
          type="button"
          aria-label={iconLabel(name)}
          aria-pressed={selected === name}
          className={cn(
            OPTION_CLASS_NAME,
            selected === name && [SELECTED_OPTION_CLASS_NAME, colorClassName],
          )}
          onClick={() => onSelect(name)}
        >
          <PickerIcon name={name} />
        </button>
      ))}
    </div>
  );
}

function LucideIconPane({
  draft,
  savedIcon,
  onDraftChange,
}: {
  readonly draft: ProjectIconDraft;
  readonly savedIcon: string | null;
  readonly onDraftChange: (draft: ProjectIconDraft) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const matches = filterProjectIconNames(query);
  const colorClassName = projectIconColorClassName(draft.color);
  const select = (iconName: string) => onDraftChange({ ...draft, iconName });
  // A saved or picked icon outside the sections stays visible at the top.
  const current = [...new Set([draft.iconName, savedIcon])].filter(
    (name): name is string => name !== null && !matches.includes(name),
  );

  return (
    <div className="space-y-3">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        {/* Native search inputs clear on Escape even during IME composition. */}
        <InputGroupInput
          type="text"
          role="searchbox"
          value={query}
          aria-label={gt`Search Lucide icons`}
          placeholder={gt`Search all Lucide icons`}
          autoComplete="off"
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229)
              return;
            if (!query && !event.repeat) return;
            event.stopPropagation();
            setQuery("");
          }}
        />
      </InputGroup>
      {/* A fixed height keeps the centered dialog still as results change; the wrapper
        sizes it because ScrollArea's own `size-full` beats a height class. */}
      <div className="h-64">
        <ScrollArea scrollFade>
          <div className="space-y-3 p-0.5">
            {query.trim() ? (
              matches.length > 0 ? (
                <IconGrid
                  names={matches}
                  selected={draft.iconName}
                  colorClassName={colorClassName}
                  onSelect={select}
                />
              ) : (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  <T>No icons found.</T>
                </p>
              )
            ) : (
              <>
                {current.length > 0 ? (
                  <section>
                    <PickerSectionLabel>
                      <T>Current</T>
                    </PickerSectionLabel>
                    <IconGrid
                      names={current}
                      selected={draft.iconName}
                      colorClassName={colorClassName}
                      onSelect={select}
                    />
                  </section>
                ) : null}
                {PROJECT_ICON_CATEGORIES.map((category) => (
                  <section key={category.icons[0]} aria-label={m(category.label)}>
                    <PickerSectionLabel>{m(category.label)}</PickerSectionLabel>
                    <IconGrid
                      names={category.icons}
                      selected={draft.iconName}
                      colorClassName={colorClassName}
                      onSelect={select}
                    />
                  </section>
                ))}
              </>
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}

function EmojiPane({
  draft,
  pickedEmoji,
  onDraftChange,
  onPickedEmojiChange,
  onKeyDown,
}: {
  readonly draft: ProjectIconDraft;
  readonly pickedEmoji: string;
  readonly onDraftChange: (draft: ProjectIconDraft) => void;
  readonly onPickedEmojiChange: (emoji: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [customEmoji, setCustomEmoji] = useState(
    PROJECT_EMOJIS.some((option) => option.emoji === draft.emoji) ? "" : draft.emoji,
  );
  return (
    <div className="space-y-3">
      <div className="h-56">
        <ScrollArea scrollFade>
          <div className="space-y-3 p-0.5">
            {PROJECT_EMOJI_CATEGORIES.map((category) => (
              <section key={category.emojis[0]?.emoji} aria-label={m(category.label)}>
                <PickerSectionLabel>{m(category.label)}</PickerSectionLabel>
                <div className={GRID_CLASS_NAME}>
                  {category.emojis.map((option) => (
                    <button
                      key={option.emoji}
                      type="button"
                      aria-label={m(option.label)}
                      aria-pressed={draft.emoji === option.emoji}
                      className={cn(
                        OPTION_CLASS_NAME,
                        "text-xl",
                        draft.emoji === option.emoji && SELECTED_OPTION_CLASS_NAME,
                      )}
                      onClick={() => {
                        setCustomEmoji("");
                        onPickedEmojiChange(option.emoji);
                        onDraftChange({ ...draft, emoji: option.emoji });
                      }}
                    >
                      {option.emoji}
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </ScrollArea>
      </div>
      <div>
        <PickerSectionLabel>
          <T>Or paste any emoji</T>
        </PickerSectionLabel>
        <Input
          value={customEmoji}
          aria-label={gt`Custom emoji`}
          placeholder={gt`Paste an emoji`}
          aria-invalid={customEmoji.trim() !== "" && firstEmoji(customEmoji) === null}
          autoComplete="off"
          onChange={(event) => {
            const value = event.currentTarget.value;
            setCustomEmoji(value);
            onDraftChange({
              ...draft,
              emoji: value.trim() ? (firstEmoji(value) ?? value) : pickedEmoji,
            });
          }}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}

/**
 * The icon, emoji, and monogram picker. It is controlled, so a dialog can embed it and save the
 * draft with its other fields; `preview` shows the result where it will render. `onEnter` runs on
 * Enter in the letters and custom emoji fields, for hosts that are not a form.
 */
export function ProjectIconPicker({
  draft,
  savedIcon,
  onDraftChange,
  preview,
  image,
  onEnter,
}: {
  readonly draft: ProjectIconDraft;
  readonly savedIcon: string | null;
  readonly onDraftChange: (draft: ProjectIconDraft) => void;
  readonly preview: ReactNode;
  readonly image?: PickerImageMode | undefined;
  readonly onEnter?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  // Emptying the custom emoji box falls back to the grid pick. It lives here, not in
  // EmojiPane, because the pane remounts on every tab switch.
  const [pickedEmoji, setPickedEmoji] = useState(() =>
    PROJECT_EMOJIS.some((option) => option.emoji === draft.emoji) ? draft.emoji : "",
  );
  const validMonogram = isValidProjectMonogram(
    draft.letters.normalize("NFKC").trim().toUpperCase(),
  );
  const enterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      !onEnter ||
      event.key !== "Enter" ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    onEnter();
  };
  return (
    <div className="space-y-4">
      {preview}
      <ToggleGroup
        aria-label={gt`Icon type`}
        variant="segmented"
        className="w-full *:flex-1"
        value={[image?.active ? "image" : draft.mode]}
        onValueChange={(next) => {
          const mode = next[0];
          if (mode === "image" && image) image.onActiveChange(true);
          if (mode === "lucide" || mode === "emoji" || mode === "monogram") {
            image?.onActiveChange(false);
            onDraftChange({ ...draft, mode });
          }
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
        {image ? (
          <Toggle value="image">
            <T>Image</T>
          </Toggle>
        ) : null}
      </ToggleGroup>

      {draft.mode !== "emoji" && !image?.active ? (
        <div>
          <PickerSectionLabel>
            <T>Color</T>
          </PickerSectionLabel>
          <div className="flex flex-wrap" role="group" aria-label={gt`Icon color`}>
            {PROJECT_ICON_COLORS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-label={m(option.label)}
                aria-pressed={draft.color === option.value}
                className="flex size-6 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => onDraftChange({ ...draft, color: option.value })}
              >
                <span
                  className={cn(
                    "size-3.5 rounded-full",
                    option.swatchClassName,
                    draft.color === option.value &&
                      "ring-2 ring-foreground/80 ring-offset-2 ring-offset-popover",
                  )}
                />
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {image?.active ? (
        image.pane
      ) : draft.mode === "lucide" ? (
        <LucideIconPane draft={draft} savedIcon={savedIcon} onDraftChange={onDraftChange} />
      ) : draft.mode === "emoji" ? (
        <EmojiPane
          draft={draft}
          pickedEmoji={pickedEmoji}
          onDraftChange={onDraftChange}
          onPickedEmojiChange={setPickedEmoji}
          onKeyDown={enterKeyDown}
        />
      ) : (
        <div className="space-y-1.5">
          <label
            htmlFor="project-monogram"
            className="block text-xs font-medium text-muted-foreground"
          >
            <T>Letters</T>
          </label>
          <Input
            id="project-monogram"
            value={draft.letters}
            className="w-28"
            onChange={(event) => onDraftChange({ ...draft, letters: event.currentTarget.value })}
            onKeyDown={enterKeyDown}
            aria-describedby="project-monogram-hint"
            aria-invalid={!validMonogram}
            autoComplete="off"
          />
          <p
            id="project-monogram-hint"
            className={cn(
              "text-xs",
              validMonogram ? "text-muted-foreground" : "text-destructive-foreground",
            )}
          >
            <T>One or two letters or numbers.</T>
          </p>
        </div>
      )}
    </div>
  );
}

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
  const [draft, setDraft] = useState(() =>
    initialProjectIconDraft(current?.kind === "image" ? null : current, projectName),
  );
  const [imageActive, setImageActive] = useState(current?.kind === "image");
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
  const showImage = target.allowImage === true && imageActive;
  const icon = projectIconFromDraft(draft);
  const shown = icon ?? {
    kind: "monogram",
    text: deriveProjectIdentity(projectName).monogram,
    color: draft.color,
  };
  const canSave = showImage ? image !== null : icon !== null;
  const save = () => {
    if (showImage) {
      if (!image || !target.allowImage) return;
      target.onSelect(image);
    } else {
      if (!icon) return;
      target.onSelect(icon);
    }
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
      <DialogPanel>
        <ProjectIconPicker
          draft={draft}
          savedIcon={current?.kind === "lucide" ? current.name : null}
          onDraftChange={setDraft}
          image={
            target.allowImage
              ? {
                  active: imageActive,
                  onActiveChange: setImageActive,
                  pane: (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="provider-icon-image"
                        className="block text-xs font-medium text-muted-foreground"
                      >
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
                        className={cn(
                          "text-xs",
                          imageError ? "text-destructive-foreground" : "text-muted-foreground",
                        )}
                      >
                        {imageErrorText ??
                          gt`SVG, PNG or WebP, up to ${{ size: IMAGE_MAX_KB }} KB.`}
                      </p>
                    </div>
                  ),
                }
              : undefined
          }
          onEnter={save}
          preview={
            <div className="flex items-center gap-3 rounded-xl border bg-muted/40 p-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-lg border bg-background">
                {showImage ? (
                  image ? (
                    <img
                      alt={gt`Image preview`}
                      src={providerInstanceImageIconSrc(image)}
                      className="size-8 object-contain"
                    />
                  ) : null
                ) : (
                  <ProjectIconGlyph
                    icon={shown}
                    className={shown.kind === "monogram" ? "size-8" : "size-6"}
                  />
                )}
              </span>
              <div className="min-w-0">
                <div className="truncate text-sm font-medium" dir={textDirection(projectName)}>
                  {projectName}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {showImage
                    ? gt`Image`
                    : shown.kind === "lucide"
                      ? iconLabel(shown.name)
                      : shown.kind === "emoji"
                        ? gt`Emoji`
                        : gt`Monogram`}
                </div>
              </div>
            </div>
          }
        />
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
