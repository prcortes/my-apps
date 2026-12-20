#!/usr/bin/env node
/**
 * Build a deterministic OTA manifest for one app bundle.
 *
 * Usage:
 *   node scripts/build-manifest.mjs <app-name> <version> <minNativeVersionCode> <notes>
 *
 * Scans public/<app-name>/ (excluding manifest.json), hashes every file with
 * SHA-256, and writes public/<app-name>/manifest.json.
 */

import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MANIFEST_NAME = "manifest.json";

export function usage() {
  return "Usage: node scripts/build-manifest.mjs <app-name> <version> <minNativeVersionCode> <notes>";
}

export function parseArgs(argv) {
  const [app, version, minNativeVersionCodeRaw, ...noteParts] = argv;
  const notes = noteParts.join(" ").trim();

  if (!app || !version || minNativeVersionCodeRaw === undefined || !notes) {
    throw new Error(usage());
  }

  if (!/^[a-z0-9][a-z0-9-]*$/.test(app)) {
    throw new Error(
      `Invalid app name "${app}". Use lowercase letters, digits, and hyphens.`,
    );
  }

  const minNativeVersionCode = Number(minNativeVersionCodeRaw);
  if (!Number.isInteger(minNativeVersionCode) || minNativeVersionCode < 1) {
    throw new Error(
      `minNativeVersionCode must be an integer >= 1, got "${minNativeVersionCodeRaw}"`,
    );
  }

  return { app, version, minNativeVersionCode, notes };
}

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export async function listBundleFiles(appDir) {
  const files = [];

  async function walk(currentDir, relativeDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = relativeDir
        ? `${relativeDir}/${entry.name}`
        : entry.name;
      const absolutePath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        await walk(absolutePath, relativePath);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      if (relativePath === MANIFEST_NAME) {
        continue;
      }

      files.push(relativePath);
    }
  }

  await walk(appDir, "");
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files;
}

export async function collectFileEntries(appDir) {
  const relativePaths = await listBundleFiles(appDir);
  const files = [];

  for (const relativePath of relativePaths) {
    const absolutePath = path.join(appDir, ...relativePath.split("/"));
    const contents = await readFile(absolutePath);
    const info = await stat(absolutePath);
    files.push({
      path: relativePath,
      sha256: sha256Hex(contents),
      size: info.size,
    });
  }

  return files;
}

export function formatPublishedAt(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function buildManifest({
  app,
  version,
  minNativeVersionCode,
  notes,
  files,
  publishedAt = formatPublishedAt(),
}) {
  return {
    app,
    version,
    minNativeVersionCode,
    publishedAt,
    notes,
    files,
  };
}

export function serializeManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export async function writeManifest({
  repoRoot = process.cwd(),
  app,
  version,
  minNativeVersionCode,
  notes,
  publishedAt,
}) {
  const appDir = path.join(repoRoot, "public", app);
  const appStat = await stat(appDir).catch(() => null);
  if (!appStat || !appStat.isDirectory()) {
    throw new Error(`App directory not found: public/${app}/`);
  }

  const files = await collectFileEntries(appDir);
  const manifest = buildManifest({
    app,
    version,
    minNativeVersionCode,
    notes,
    files,
    publishedAt,
  });
  const outputPath = path.join(appDir, MANIFEST_NAME);
  await writeFile(outputPath, serializeManifest(manifest), "utf8");
  return { outputPath, manifest };
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const { outputPath, manifest } = await writeManifest(args);
  process.stdout.write(
    `Wrote ${path.relative(process.cwd(), outputPath)} (${manifest.files.length} files)\n`,
  );
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
