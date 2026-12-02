"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { inspectArchive } = require("../src/core/archive");

test("archive inspection rejects a missing archive", async () => {
  await assert.rejects(inspectArchive("missing.wacz"), /ENOENT/);
});

test("archive inspection reads collection metadata and page entries", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-test-"));
  try {
    await fs.mkdir(path.join(dir, "pages"));
    await fs.mkdir(path.join(dir, "archive"));
    await fs.mkdir(path.join(dir, "indexes"));
    await fs.writeFile(path.join(dir, "datapackage.json"), JSON.stringify({ profile: "data-package", wacz_version: "1.1.1", resources: [] }));
    await fs.writeFile(path.join(dir, "pages/pages.jsonl"), '{"format":"json-pages-1.0"}\n{"url":"https://example.com/","ts":"2026-01-01T00:00:00Z"}\n');
    await fs.writeFile(path.join(dir, "archive/data.warc"), "WARC fixture");
    await fs.writeFile(path.join(dir, "indexes/index.cdxj"), "CDXJ fixture");
    execFileSync("zip", ["-q", "-r", "sample.wacz", "datapackage.json", "pages", "archive", "indexes"], { cwd: dir });
    const result = await inspectArchive(path.join(dir, "sample.wacz"));
    assert.equal(result.manifest.wacz_version, "1.1.1");
    assert.equal(result.pages.length, 1);
    assert.equal(result.pages[0].url, "https://example.com/");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
