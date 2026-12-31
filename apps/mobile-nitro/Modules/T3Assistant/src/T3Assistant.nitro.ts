import { Android, type HybridObject } from "nitro-core";
import type { ViewController } from "nitro-ui-renderer/hybrids";

export * from "#nitro/T3Assistant";

/** What the open panel can offer to send. An empty string means that there is none. */
export interface AssistantPanelState {
  readonly isOpen: boolean;
  /** The theme of the panel's window. The app learns of a switch only when its own window is back. */
  readonly isDark: boolean;
  /** Grows with each press of the assistant button and each share. */
  readonly id: number;
  readonly isShare: boolean;
  readonly appName: string;
  readonly appPackage: string;
  readonly screenText: string;
  readonly hasScreenshot: boolean;
  readonly sharedText: string;
  readonly hasSharedImage: boolean;
  readonly sharedImageFailed: boolean;
}

/** Paths are relative, as T3Platform takes them. */
export interface StagedImage {
  readonly path: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly width: number;
  readonly height: number;
  readonly thumbnailPath: string;
}

/** Fork: the Android assistant button and its see-through panel over the app in front. */
@Android({ language: "kotlin", implementation: { className: "HybridT3Assistant" } })
export declare class T3Assistant extends HybridObject {
  public constructor();

  /** Called when a panel opens or closes, and as the screen or a shared image arrives. */
  setListener(onChange: (state: AssistantPanelState) => void): void;

  /** Puts a rendered React root into the open panel window. */
  showPanel(content: ViewController): void;

  closePanel(): void;

  /** Colors the text fields until the panel closes. The app's own colors come back then. */
  setFieldColors(text: string, placeholder: string, cursor: string): void;

  /**
   * Brings the app itself to the front, which closes the panel. False, and nothing opens, without a
   * panel in front or on a locked phone.
   */
  openMainWindow(): boolean;

  /** Asks over the panel. The app's own request would open in the main window. */
  requestMicrophone(): Promise<boolean>;

  /** Set while the owner speaks, because the panel closes with the screen. */
  keepScreenOn(on: boolean): void;

  /**
   * Writes the `screenshot` or `sharedImage`, fitted to the limits, and its thumbnail to files of
   * the composer. It takes the image at once, so the panel can close meanwhile.
   */
  stageImage(
    kind: string,
    maxEdge: number,
    maxBytes: number,
    types: string[],
  ): Promise<StagedImage>;

  /** Writes the text of the screen to a file of the composer, and answers its path. */
  stageText(text: string): Promise<string>;

  /** Deletes the files of a killed app that no saved draft and no waiting message names. */
  removeLeftFiles(): Promise<void>;

  /** Whether this Android can open the panel: 10 or later. */
  isSupported(): boolean;

  /** Whether the assistant button opens this app. */
  isAssistant(): boolean;

  /** Opens the Android page to choose the digital assistant app. */
  openAssistantChoice(): void;

  /** JSON, empty before the first write. The native side reads `screenshot` and `screenText`. */
  readSettings(): string;

  writeSettings(json: string): void;
}
