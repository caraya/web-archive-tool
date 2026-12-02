#!/usr/bin/env node
"use strict";

const { capture } = require("../src/core/capture");
const { inspectArchive } = require("../src/core/archive");
const { parseArgs } = require("node:util");

async function main(args) {
  const [command, ...options] = args;
  if (!command || command === "--help" || command === "-h") {
    console.log("Otter: capture and inspect WACZ archives\n\nUsage:\n  otter capture <url> <output.wacz> [--crawl] [--scope origin|host] [--pages N] [--depth N] [--minutes N] [--megabytes N]\n  otter inspect <archive.wacz>");
    return;
  }
  if (command === "capture") {
    const parsed = parseArgs({ args: options, allowPositionals: true, options: {
      crawl: { type: "boolean" }, scope: { type: "string" }, pages: { type: "string" },
      depth: { type: "string" }, minutes: { type: "string" }, megabytes: { type: "string" }
    } });
    if (parsed.positionals.length !== 2) throw new Error("Capture requires a URL and output path.");
    if (!parsed.values.crawl && Object.keys(parsed.values).length) throw new Error("Crawl options require --crawl.");
    const settings = { mode: parsed.values.crawl ? "crawl" : "page" };
    if (parsed.values.scope !== undefined) settings.scope = parsed.values.scope;
    for (const key of ["pages", "depth", "minutes", "megabytes"]) {
      if (parsed.values[key] !== undefined) {
        if (!/^\d+$/.test(parsed.values[key])) throw new Error(`${key} must be a whole number.`);
        settings[key] = Number(parsed.values[key]);
      }
    }
    const result = await capture(parsed.positionals[0], parsed.positionals[1], settings);
    console.log(`Saved ${result.path}\nArchived pages: ${result.report ? result.report.captured : result.pages.length}`);
    if (result.report) {
      console.log(`Crawl ${result.report.stopReason === "completed" ? "completed" : `partial (${result.report.stopReason})`}; captured: ${result.report.captured}, failed: ${result.report.failed.length}, skipped: ${result.report.skipped.length}, unknown: ${result.report.unknown.length}\nReport: ${result.reportPath}`);
    }
    return;
  }
  if (command === "inspect" && options.length === 1) {
    console.log(JSON.stringify(await inspectArchive(options[0]), null, 2));
    return;
  }
  throw new Error("Invalid arguments. Run otter --help for usage.");
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`Otter: ${error.message}`);
  process.exitCode = 1;
});
