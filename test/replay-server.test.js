"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { startReplayServer, parseRange, createArchiveStream } = require("../src/core/replay-server");

test("replay server reports an inaccessible archive", async () => {
  await assert.rejects(startReplayServer("missing.wacz"), /ENOENT/);
});

test("byte ranges handle bounded, suffix, and unsatisfiable requests", () => {
  assert.deepEqual(parseRange("bytes=2-4", 10), { start: 2, end: 4 });
  assert.deepEqual(parseRange("bytes=-3", 10), { start: 7, end: 9 });
  assert.deepEqual(parseRange("bytes=8-", 10), { start: 8, end: 9 });
  assert.equal(parseRange("bytes=10-", 10), null);
  assert.equal(parseRange("bytes=0-1,4-5", 10), null);
});

test("repeated archive range reads do not accumulate file-handle listeners", async () => {
  const file = await fs.open(path.join(__dirname, "../package.json"), "r");
  try {
    const baseline = file.listenerCount("close");
    const expected = Buffer.alloc(10);
    await file.read(expected, 0, expected.length, 0);
    for (let i = 0; i < 12; i++) {
      const chunks = [];
      for await (const chunk of createArchiveStream(file, 0, 9)) chunks.push(chunk);
      assert.deepEqual(Buffer.concat(chunks), expected);
      assert.equal(file.listenerCount("close"), baseline);
    }
  } finally {
    await file.close();
  }
});

test("concurrent and interrupted reads preserve the shared archive handle", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-replay-test-"));
  const contents = Buffer.alloc(200000);
  for (let i = 0; i < contents.length; i++) contents[i] = i % 251;
  const archive = path.join(dir, "archive.wacz");
  await fs.writeFile(archive, contents);
  const file = await fs.open(archive, "r");
  const collect = async (stream) => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  try {
    const ranges = [[0, 99999], [50000, 150000], [199900, 199999]];
    const results = await Promise.all(ranges.map(([start, end]) => collect(createArchiveStream(file, start, end))));
    for (let i = 0; i < ranges.length; i++) {
      assert.deepEqual(results[i], contents.subarray(ranges[i][0], ranges[i][1] + 1));
    }
    for await (const chunk of createArchiveStream(file, 0, contents.length - 1)) {
      assert.ok(chunk.length > 0);
      break;
    }
    assert.deepEqual(await collect(createArchiveStream(file, 10, 19)), contents.subarray(10, 20));
    assert.equal(file.listenerCount("close"), 0);
    await assert.rejects(collect(createArchiveStream(file, contents.length - 1, contents.length + 1)), /ended before/);
  } finally {
    await file.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
