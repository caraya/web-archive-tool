"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { inspectArchive } = require("./archive");

async function readJsonLines(file) {
  const contents = await fs.readFile(file, "utf8");
  return contents.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
    .filter((entry) => !entry.format?.startsWith("json-pages-"));
}

function validateUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Enter a valid HTTP or HTTPS URL.");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("Enter an HTTP or HTTPS URL without embedded credentials.");
  }
  return parsed.href;
}

function summarizeCaptureFailure(output) {
  const errors = [];
  const other = [];
  const causes = [];
  let cause;
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      other.push(line.trim());
      continue;
    }
    if (entry && typeof entry.message === "string") {
      let message = entry.message.replace(/\s+/g, " ").trim();
      if (entry.logLevel === "error" && typeof entry.details?.message === "string") {
        const detail = entry.details.message.replace(/\s+/g, " ").trim();
        if (detail && !message.includes(detail)) message += `: ${detail}`;
      }
      if (entry.logLevel === "error") {
        errors.push(message);
        if (typeof entry.details?.page === "string") {
          cause = causes.findLast((item) => item.page === entry.details.page && item.message);
        }
      } else {
        other.push(message);
        if (entry.logLevel === "warn" && entry.details?.type === "exception" &&
            typeof entry.details.message === "string" && typeof entry.details.page === "string" &&
            (entry.details.url === undefined || entry.details.url === entry.details.page)) {
          causes.push({ page: entry.details.page, message: entry.details.message.replace(/\s+/g, " ").trim() });
        }
      }
    } else {
      other.push(line.trim());
    }
  }
  const messages = errors.length ? errors : other;
  const summary = [...new Set(messages)].slice(-2).join("; ");
  return [cause && `Diagnostic: ${cause.message}`, summary].filter(Boolean).join("; ").slice(0, 500) ||
    "check Docker Desktop and the URL";
}

async function capture(url, output, options = {}) {
  const target = validateUrl(url);
  if (typeof output !== "string" || !output.toLowerCase().endsWith(".wacz")) {
    throw new Error("Output path must end in .wacz.");
  }
  if (options.mode !== undefined && !["page", "crawl"].includes(options.mode)) {
    throw new Error("Capture mode must be page or crawl.");
  }
  const crawl = options.mode === "crawl";
  const settings = { scope: "origin", pages: 50, depth: 5, minutes: 30, megabytes: 10, ...options };
  if (crawl) {
    if (!["origin", "host"].includes(settings.scope)) throw new Error("Scope must be origin or host.");
    for (const [name, min, max] of [["pages", 1, 100000], ["depth", 0, 100], ["minutes", 1, 1440], ["megabytes", 1, 1000000]]) {
      if (!Number.isSafeInteger(settings[name]) || settings[name] < min || settings[name] > max) {
        throw new Error(`${name} must be an integer between ${min} and ${max}.`);
      }
    }
  }
  const destination = path.resolve(output);
  const work = await fs.mkdtemp(path.join(path.dirname(destination), ".otter-capture-"));
  try {
    const origin = new URL(target).origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const scopeArgs = crawl
      ? ["--scopeType", settings.scope === "origin" ? "custom" : "host",
        ...(settings.scope === "origin" ? ["--include", `^${origin}(?:/|$)`] : []),
        "--limit", String(settings.pages), "--depth", String(settings.depth),
        "--timeLimit", String(settings.minutes * 60), "--sizeLimit", String(settings.megabytes * 1024 * 1024),
        "--useRobots", "--reportSkipped", "--failOnInvalidStatus"]
      : ["--scopeType", "page", "--limit", "1"];
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn("docker", [
        "run", "--rm", "--mount", `type=bind,source=${work},target=/crawls`,
        "webrecorder/browsertrix-crawler:1.15.0", "crawl", "--url", target,
        ...scopeArgs, "--generateWACZ", "--collection", "otter"
      ], { stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      const collect = (chunk) => { output = (output + chunk).slice(-8192); };
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      child.on("error", (error) => reject(new Error(`Unable to start Docker: ${error.message}`)));
      child.on("close", (code) => {
        if (code === 0 || (crawl && [14, 15].includes(code))) resolve(code);
        else reject(new Error(`Browsertrix failed (exit ${code}): ${summarizeCaptureFailure(output)}`));
      });
    });
    const collection = path.join(work, "collections", "otter");
    const archive = path.join(collection, "otter.wacz");
    const info = await inspectArchive(archive);
    if (info.pages.length === 0) throw new Error("Capture produced no archived pages.");
    if (!crawl) {
      await fs.copyFile(archive, destination, require("node:fs").constants.COPYFILE_EXCL);
      return { path: destination, ...info };
    }
    const [seeds, extra, skipped] = await Promise.all([
      readJsonLines(path.join(collection, "pages", "pages.jsonl")),
      readJsonLines(path.join(collection, "pages", "extraPages.jsonl")),
      readJsonLines(path.join(collection, "reports", "skippedPages.jsonl"))
    ]);
    const allPages = [...seeds, ...extra];
    const failed = [];
    const unknown = [];
    for (const page of allPages) {
      if (page.loadState < 2 || page.status >= 400) failed.push(page);
      else if (typeof page.loadState !== "number") unknown.push(page);
    }
    const report = {
      url: target, scope: settings.scope, limits: {
        pages: settings.pages, depth: settings.depth, minutes: settings.minutes, megabytes: settings.megabytes
      },
      stopReason: exitCode === 14 ? "sizeLimit" : exitCode === 15 ? "timeLimit" : "completed",
      captured: allPages.length - failed.length - unknown.length,
      failed,
      skipped,
      unknown
    };
    const reportPath = `${destination}.report.json`;
    await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    try {
      await fs.copyFile(archive, destination, require("node:fs").constants.COPYFILE_EXCL);
    } catch (error) {
      await fs.unlink(reportPath);
      throw error;
    }
    return { path: destination, ...info, report, reportPath };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

module.exports = { validateUrl, capture };
