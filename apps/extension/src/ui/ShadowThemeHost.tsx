import "./initI18n";
import type { BrowserExtensionAppearance } from "@t3tools/contracts/forkExtension";
import { applyThemeStyle, publishedThemeStyle } from "@t3web/forkThemeStyle";
import { GTProvider } from "gt-react";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef } from "react";

import { resolveExtensionTheme } from "../shared/theme";

/**
 * Applies T3 Code's active theme (built-in or published custom theme, color variables,
 * fork border/radius/shadow tokens, sanitized theme CSS, and custom theme icon pack)
 * to either a Shadow DOM container or a normal extension document root.
 */
export function ThemeSurface({
  appearance,
  className,
  children,
}: {
  readonly appearance: BrowserExtensionAppearance | null;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const resolved = resolveExtensionTheme(appearance);

  // Before paint: a new mount must never show one frame without the theme tokens.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    applyThemeStyle(el, appearance?.theme ? publishedThemeStyle(appearance.theme) : undefined);
  }, [appearance?.theme]);

  const inlineStyle: CSSProperties = {
    ...(resolved.cssVariables as CSSProperties),
    colorScheme: resolved.appearance,
  };

  return (
    <GTProvider locale="en">
      <div
        ref={rootRef}
        data-t3-theme-root=""
        data-app-sidebar=""
        {...resolved.dataAttributes}
        className={`${resolved.appearance}${className ? ` ${className}` : ""}`}
        style={inlineStyle}
      >
        {resolved.sanitizedCss ? <style>{resolved.sanitizedCss}</style> : null}
        {children}
      </div>
    </GTProvider>
  );
}
