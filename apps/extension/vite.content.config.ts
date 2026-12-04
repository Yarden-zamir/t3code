import * as NodePath from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";
import { viteCacheDir as forkViteCacheDir } from "../../scripts/lib/fork-build-cache.cjs";

const webSrc = NodePath.resolve(import.meta.dirname, "../web/src");
const webAssetsShim = NodePath.resolve(import.meta.dirname, "src/shims/webAssets.ts");
const webUtilsShim = NodePath.resolve(import.meta.dirname, "src/shims/webUtils.ts");

const webAssetsTarget = NodePath.resolve(webSrc, "state/assets");
const webUtilsTarget = NodePath.resolve(webSrc, "lib/utils");

const shimWebInternalsPlugin = {
  name: "t3-extension-shim-web-internals",
  enforce: "pre" as const,
  resolveId(source: string, importer: string | undefined) {
    if (source.startsWith("@t3tools/")) return null;
    const resolved =
      source.startsWith(".") && importer
        ? NodePath.resolve(NodePath.dirname(importer), source)
        : source;
    if (resolved === webAssetsTarget || resolved === `${webAssetsTarget}.ts`) {
      return webAssetsShim;
    }
    if (resolved === webUtilsTarget || resolved === `${webUtilsTarget}.ts`) {
      return webUtilsShim;
    }
    return null;
  },
};

export default defineConfig({
  cacheDir: forkViteCacheDir(import.meta.url)!,
  publicDir: false,
  plugins: [shimWebInternalsPlugin, react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@t3web\/state\/assets$/, replacement: webAssetsShim },
      { find: /^~\/state\/assets$/, replacement: webAssetsShim },
      { find: /^~\/lib\/utils$/, replacement: webUtilsShim },
      { find: "@t3web", replacement: webSrc },
      { find: "~", replacement: webSrc },
    ],
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    sourcemap: false,
    cssCodeSplit: false,
    lib: {
      entry: NodePath.resolve(import.meta.dirname, "src/content/index.tsx"),
      name: "T3CodeExtensionContent",
      formats: ["iife"],
      fileName: () => "content.js",
    },
    rollupOptions: {
      output: {
        assetFileNames: "content[extname]",
      },
    },
  },
});
