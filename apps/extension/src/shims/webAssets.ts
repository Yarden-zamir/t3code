// Extension renders project icons from server-provided ProjectIconOverride and inline favicon data URLs,
// so the web app's atom-backed asset loader is never invoked here.
export const projectFaviconUrlAtom = null;
export function refreshProjectFaviconUrl(): void {}
