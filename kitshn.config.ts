import { defineApp } from "kitshn";

// Fork: the Android APK mirror on apk.yarden-zamir.com (scripts/apk-mirror/worker.js), public.
export default defineApp({
  "cf-app": {
    main: "scripts/apk-mirror/worker.js",
    compatibilityDate: "2026-10-01",
    vars: { REPO: "Yarden-zamir/t3code" },
    hostname: "apk.yarden-zamir.com",
  },
  public: true,
});
