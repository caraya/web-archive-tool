"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { Readable } = require("node:stream");

function parseRange(range, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2]) || size === 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return null;
  return { start, end };
}

function createArchiveStream(file, start, end) {
  return Readable.from((async function* () {
    let position = start;
    while (position <= end) {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, end - position + 1));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) throw new Error("Archive ended before the requested range.");
      position += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
  })(), { objectMode: false });
}

async function startReplayServer(archivePath) {
  const file = await fs.promises.open(archivePath, "r");
  let stat;
  try {
    stat = await file.stat();
    if (!stat.isFile()) throw new Error("Archive is not a regular file.");
  } catch (error) {
    await file.close();
    throw error;
  }
  const archiveUrl = `/archive/${randomBytes(24).toString("hex")}.wacz`;
  const replayDir = path.dirname(require.resolve("replaywebpage/index.html"));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Otter archive viewer</title><style>html,body,replay-web-page{display:block;width:100%;height:100%;margin:0}</style><script src="/ui.js"></script></head><body><replay-web-page source="${archiveUrl}" replayBase="/replay/"></replay-web-page></body></html>`;
  const server = http.createServer((request, response) => {
    let url;
    try {
      url = new URL(request.url, "http://localhost");
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      response.writeHead(405).end();
      return;
    }
    if (url.pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      response.end(request.method === "HEAD" ? undefined : html);
      return;
    }
    const asset = url.pathname === "/ui.js" ? "ui.js" : url.pathname === "/replay/sw.js" ? "sw.js" : null;
    if (asset) {
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      if (request.method === "HEAD") return response.end();
      const stream = fs.createReadStream(path.join(replayDir, asset));
      stream.on("error", () => response.destroy());
      stream.pipe(response);
      return;
    }
    if (url.pathname !== archiveUrl) return response.writeHead(404).end();
    let start = 0;
    let end = stat.size - 1;
    const range = request.headers.range;
    if (range) {
      const bounds = parseRange(range, stat.size);
      if (!bounds) {
        return response.writeHead(416, { "Content-Range": `bytes */${stat.size}` }).end();
      }
      ({ start, end } = bounds);
    }
    const headers = { "Content-Type": "application/wacz", "Accept-Ranges": "bytes", "Content-Length": stat.size === 0 ? 0 : end - start + 1, "Cache-Control": "no-store" };
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
    response.writeHead(range ? 206 : 200, headers);
    if (request.method === "HEAD" || stat.size === 0) return response.end();
    const stream = createArchiveStream(file, start, end);
    stream.on("error", () => response.destroy());
    response.on("close", () => stream.destroy());
    stream.pipe(response);
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
  } catch (error) {
    await file.close();
    throw error;
  }
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    archiveUrl,
    close: async () => {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await file.close();
    }
  };
}

module.exports = { startReplayServer, parseRange, createArchiveStream };
