/** Fork: the icons of a sidebar tab, by the id that the setting keeps, with their lucide names. */
export const SIDEBAR_TAB_ICONS = {
  /** Drawn by each client. A tab without a choice shows it too. */
  dot: null,
  star: "star",
  heart: "heart",
  bolt: "zap",
  flame: "flame",
  sparkles: "sparkles",
  rocket: "rocket",
  bug: "bug",
  wrench: "wrench",
  code: "code",
  terminal: "terminal",
  bot: "bot",
  branch: "git-branch",
  eye: "eye",
  clock: "clock",
  calendar: "calendar",
  bell: "bell",
  flag: "flag",
  bookmark: "bookmark",
  tag: "tag",
  inbox: "inbox",
  archive: "archive",
  folder: "folder",
  layers: "layers",
  box: "box",
  briefcase: "briefcase",
  home: "house",
  book: "book",
  globe: "globe",
  cloud: "cloud",
  server: "server",
  database: "database",
  shield: "shield",
} as const;
export type SidebarTabIconId = keyof typeof SIDEBAR_TAB_ICONS;

export const isSidebarTabIconId = (value: string): value is SidebarTabIconId =>
  Object.hasOwn(SIDEBAR_TAB_ICONS, value);
export const SIDEBAR_TAB_ICON_IDS = Object.keys(SIDEBAR_TAB_ICONS).filter(isSidebarTabIconId);
