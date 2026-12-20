import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import {
  collectFileEntries,
  parseArgs,
  serializeManifest,
  sha256Hex,
  writeManifest,
} from "./build-manifest.mjs";

const scriptPath = fileURLToPath(new URL("./build-manifest.mjs", import.meta.url));

function hashOf(text) {
  return createHash("sha256").update(text).digest("hex");
}

describe("parseArgs", () => {
  it("parses required CLI arguments and joins notes", () => {
    assert.deepEqual(
      parseArgs(["personal-budget", "1.2.3", "4", "First", "bundle"]),
      {
        app: "personal-budget",
        version: "1.2.3",
        minNativeVersionCode: 4,
        notes: "First bundle",
      },
    );
  });

  it("rejects missing arguments", () => {
    assert.throws(() => parseArgs(["audioshelf", "1.0.0"]), /Usage:/);
  });

  it("rejects invalid minNativeVersionCode", () => {
    assert.throws(
      () => parseArgs(["audioshelf", "1.0.0", "0", "notes"]),
      /minNativeVersionCode/,
    );
  });
});

describe("sha256Hex", () => {
  it("returns lowercase hex", () => {
    const digest = sha256Hex(Buffer.from("ota-bundle"));
    assert.equal(digest, hashOf("ota-bundle"));
    assert.match(digest, /^[0-9a-f]{64}$/);
  });
});

describe("writeManifest", () => {
  let repoRoot;
  let appDir;

  before(async () => {
    repoRoot = await mkdtemp(path.join(os.tmpdir(), "ota-manifest-"));
    appDir = path.join(repoRoot, "public", "demo-app");
    await mkdir(path.join(appDir, "assets"), { recursive: true });
    await writeFile(path.join(appDir, "index.html"), "<html>demo</html>\n");
    await writeFile(path.join(appDir, "assets", "app.js"), "console.log(1);\n");
    await writeFile(
      path.join(appDir, "manifest.json"),
      '{"stale":true}\n',
    );
  });

  after(async () => {
    await rm(repoRoot, { recursive: true, force: true });
  });

  it("scans bundle files, skips manifest.json, and sorts by path", async () => {
    const files = await collectFileEntries(appDir);
    assert.deepEqual(
      files.map((file) => file.path),
      ["assets/app.js", "index.html"],
    );
    assert.equal(files[0].sha256, hashOf("console.log(1);\n"));
    assert.equal(files[0].size, Buffer.byteLength("console.log(1);\n"));
    assert.equal(files[1].sha256, hashOf("<html>demo</html>\n"));
    assert.equal(files[1].size, Buffer.byteLength("<html>demo</html>\n"));
  });

  it("writes a deterministic manifest", async () => {
    const publishedAt = "2026-12-20T00:00:00Z";
    const first = await writeManifest({
      repoRoot,
      app: "demo-app",
      version: "1.0.0",
      minNativeVersionCode: 2,
      notes: "Test publish",
      publishedAt,
    });
    const second = await writeManifest({
      repoRoot,
      app: "demo-app",
      version: "1.0.0",
      minNativeVersionCode: 2,
      notes: "Test publish",
      publishedAt,
    });

    const expected = {
      app: "demo-app",
      version: "1.0.0",
      minNativeVersionCode: 2,
      publishedAt,
      notes: "Test publish",
      files: [
        {
          path: "assets/app.js",
          sha256: hashOf("console.log(1);\n"),
          size: Buffer.byteLength("console.log(1);\n"),
        },
        {
          path: "index.html",
          sha256: hashOf("<html>demo</html>\n"),
          size: Buffer.byteLength("<html>demo</html>\n"),
        },
      ],
    };

    assert.deepEqual(first.manifest, expected);
    assert.equal(serializeManifest(first.manifest), serializeManifest(second.manifest));

    const written = await readFile(path.join(appDir, "manifest.json"), "utf8");
    assert.equal(written, serializeManifest(expected));
    assert.equal(written.endsWith("\n"), true);
  });

  it("runs from the CLI against a repo root", async () => {
    const result = spawnSync(
      process.execPath,
      [scriptPath, "demo-app", "1.0.1", "3", "CLI publish"],
      { cwd: repoRoot, encoding: "utf8" },
    );

    assert.equal(result.status, 0, result.stderr);
    const written = JSON.parse(
      await readFile(path.join(appDir, "manifest.json"), "utf8"),
    );
    assert.equal(written.app, "demo-app");
    assert.equal(written.version, "1.0.1");
    assert.equal(written.minNativeVersionCode, 3);
    assert.equal(written.notes, "CLI publish");
    assert.equal(written.files.length, 2);
    assert.match(written.publishedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.deepEqual(
      written.files.map((file) => file.path),
      ["assets/app.js", "index.html"],
    );
  });
});
