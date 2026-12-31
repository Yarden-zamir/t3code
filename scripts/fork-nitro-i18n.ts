#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- plain Node script.
// Fork: Nitro reads upstream's catalogs in apps/mobile, and those stay equal to upstream. The texts
// of fork code in Nitro and in the shared packages have catalogs of their own, in
// apps/mobile-nitro/src/i18n/forkTranslations. They hold exactly the messages that upstream's lack.
//
//   vp run i18n:generate           in apps/mobile-nitro: writes them, new messages in English
//   node scripts/fork-nitro-i18n.ts --check       writes nothing; `vp run i18n:check` runs it

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { vitePlusCommand } from "./check-changed-command.ts";

export type Catalog = Readonly<Record<string, unknown>>;

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const MOBILE = NodePath.join(ROOT, "apps/mobile");
const UPSTREAM = NodePath.join(MOBILE, "src/i18n/translations");
const FORK = NodePath.join(ROOT, "apps/mobile-nitro/src/i18n/forkTranslations");

/** The messages that upstream's catalog lacks, with the fork's translation or else in English. */
export function forkCatalog(source: Catalog, upstream: Catalog, current: Catalog): Catalog {
  return Object.fromEntries(
    Object.entries(source)
      .filter(([key]) => !Object.hasOwn(upstream, key))
      .map(([key, english]) => [key, Object.hasOwn(current, key) ? current[key] : english]),
  );
}

const read = (file: string): Catalog =>
  NodeFS.existsSync(file) ? JSON.parse(NodeFS.readFileSync(file, "utf8")) : {};

/** Every message in the sources of both phone apps and the shared packages, in English. */
function scanSources(config: { readonly defaultLocale: string }): Catalog {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-nitro-i18n-"));
  try {
    const configPath = NodePath.join(folder, "gt.config.json");
    const output = NodePath.join(folder, "[locale].json");
    NodeFS.writeFileSync(configPath, JSON.stringify({ ...config, files: { gt: { output } } }));
    NodeChildProcess.execFileSync(
      process.execPath,
      ["node_modules/gt/bin/main.js", "generate", "--source-only", "--config", configPath],
      { cwd: MOBILE, stdio: ["ignore", "ignore", "inherit"] },
    );
    return read(NodePath.join(folder, `${config.defaultLocale}.json`));
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
}

function main(): void {
  const { values } = NodeUtil.parseArgs({ options: { check: { type: "boolean" } } });
  const config: { defaultLocale: string; locales: ReadonlyArray<string> } = JSON.parse(
    NodeFS.readFileSync(NodePath.join(MOBILE, "gt.config.json"), "utf8"),
  );
  const source = scanSources(config);
  const upstream = read(NodePath.join(UPSTREAM, `${config.defaultLocale}.json`));
  const changed: Array<string> = [];
  for (const locale of [config.defaultLocale, ...config.locales]) {
    const file = NodePath.join(FORK, `${locale}.json`);
    const current = read(file);
    const next = forkCatalog(source, upstream, locale === config.defaultLocale ? {} : current);
    if (NodeFS.existsSync(file) && JSON.stringify(next) === JSON.stringify(current)) continue;
    changed.push(file);
    const added = Object.keys(next).filter((key) => !Object.hasOwn(current, key));
    const removed = Object.keys(current).filter((key) => !Object.hasOwn(next, key));
    console.log(
      `${NodePath.relative(ROOT, file)}: ${added.length} new, ${removed.length} no longer needed${added.length > 0 ? `. New: ${added.join(", ")}` : ""}`,
    );
    if (values.check) continue;
    NodeFS.mkdirSync(FORK, { recursive: true });
    NodeFS.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  }
  if (changed.length === 0) {
    console.log("The fork's Nitro catalogs match the source.");
  } else if (values.check) {
    console.error(
      "Run `vp run i18n:generate` in apps/mobile-nitro, not in apps/mobile, and translate the new messages.",
    );
    process.exitCode = 1;
  } else {
    const [command, args] = vitePlusCommand(["fmt", ...changed]);
    NodeChildProcess.execFileSync(command, args, { cwd: ROOT, stdio: "inherit" });
  }
}

if (import.meta.main) main();
