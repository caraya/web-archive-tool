"use strict";

const yauzl = require("yauzl");

async function inspectArchive(path) {
  const zip = await new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, file) => error ? reject(error) : resolve(file));
  });
  const files = new Map();
  let hasWarc = false;
  let hasIndex = false;
  try {
    await new Promise((resolve, reject) => {
      zip.on("error", reject);
      zip.on("end", resolve);
      zip.on("entry", (entry) => {
        hasWarc ||= /^archive\/.+\.warc(?:\.gz)?$/.test(entry.fileName);
        hasIndex ||= /^indexes\/.+\.(?:cdx|cdxj)(?:\.gz)?$/.test(entry.fileName);
        if (!["datapackage.json", "pages/pages.jsonl"].includes(entry.fileName)) {
          zip.readEntry();
          return;
        }
        if (files.has(entry.fileName)) {
          reject(new Error(`Duplicate archive entry: ${entry.fileName}`));
          return;
        }
        if (entry.uncompressedSize > 16 * 1024 * 1024) {
          reject(new Error(`${entry.fileName} exceeds the 16 MiB inspection limit`));
          return;
        }
        files.set(entry.fileName, null);
        zip.openReadStream(entry, (error, stream) => {
          if (error) return reject(error);
          const chunks = [];
          stream.on("data", (chunk) => chunks.push(chunk));
          stream.on("error", reject);
          stream.on("end", () => {
            files.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
  if (!files.has("datapackage.json") || !files.has("pages/pages.jsonl") || !hasWarc || !hasIndex) {
    throw new Error("Not a supported WACZ: required manifest, pages, WARC, or index is missing.");
  }
  let manifest;
  let pages;
  try {
    manifest = JSON.parse(files.get("datapackage.json"));
    pages = files.get("pages/pages.jsonl").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    throw new Error(`Invalid WACZ metadata: ${error.message}`);
  }
  if (pages[0]?.format?.startsWith("json-pages-")) pages.shift();
  return { manifest, pages };
}

module.exports = { inspectArchive };
