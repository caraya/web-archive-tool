"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { validateUrl, capture } = require("../src/core/capture");

test("capture accepts only HTTP and HTTPS URLs", () => {
  assert.equal(validateUrl("https://example.com/path"), "https://example.com/path");
  assert.throws(() => validateUrl("file:///etc/passwd"), /HTTP or HTTPS/);
  assert.throws(() => validateUrl("not a url"), /HTTP or HTTPS/);
});

test("capture rejects output paths without the WACZ extension", async () => {
  await assert.rejects(capture("https://example.com", "archive.zip"), /\.wacz/);
});

test("crawl rejects invalid limits before starting Docker", async () => {
  await assert.rejects(capture("https://example.com", "archive.wacz", { mode: "crawl", pages: 0 }), /pages/i);
});

test("CLI reports Browsertrix errors without dumping informational logs", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-error-test-"));
  try {
    const docker = `#!/usr/bin/env node
console.log(JSON.stringify({ logLevel: "info", message: "Starting page", details: {} }));
    console.log(JSON.stringify({ logLevel: "warn", message: "Async load headers failed", details: { type: "exception", message: "getaddrinfo ENOTFOUND example.con", page: "https://example.con/" } }));
    console.log(JSON.stringify({ logLevel: "error", message: "Page Load Aborted: DNS Error: retry limit reached", details: { page: "https://example.con/" } }));
console.log(JSON.stringify({ logLevel: "error", message: "Crawl failed, no pages crawled successfully", details: {} }));
process.exit(9);
`;
    await fs.writeFile(path.join(dir, "docker"), docker, { mode: 0o755 });
    const cli = path.resolve(__dirname, "../bin/otter.js");
    const output = path.join(dir, "error.wacz");
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    const result = spawnSync(process.execPath, [cli, "capture", "https://example.con", output], { env, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Browsertrix failed \(exit 9\)/);
    assert.match(result.stderr, /Page Load Aborted: DNS Error: retry limit reached/);
    assert.match(result.stderr, /Crawl failed, no pages crawled successfully/);
    assert.match(result.stderr, /getaddrinfo ENOTFOUND example\.con/);
    assert.doesNotMatch(result.stderr, /Starting page|"logLevel"/);
    await assert.rejects(fs.access(output), { code: "ENOENT" });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("CLI preserves Docker diagnostics when Browsertrix does not start", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-docker-error-test-"));
  try {
    await fs.writeFile(path.join(dir, "docker"), '#!/usr/bin/env node\nconsole.error("docker: Cannot connect to the Docker daemon");\nprocess.exit(125);\n', { mode: 0o755 });
    const cli = path.resolve(__dirname, "../bin/otter.js");
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    const result = spawnSync(process.execPath, [cli, "capture", "https://example.com", path.join(dir, "error.wacz")], { env, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cannot connect to the Docker daemon/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("CLI includes the underlying cause from a Browsertrix error", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-cause-test-"));
  try {
    const docker = `#!/usr/bin/env node
console.log(JSON.stringify({ logLevel: "error", message: "Navigation failed", details: { message: "net::ERR_CONNECTION_REFUSED" } }));
process.exit(9);
`;
    await fs.writeFile(path.join(dir, "docker"), docker, { mode: 0o755 });
    const cli = path.resolve(__dirname, "../bin/otter.js");
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    const result = spawnSync(process.execPath, [cli, "capture", "https://example.com", path.join(dir, "error.wacz")], { env, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Navigation failed/);
    assert.match(result.stderr, /net::ERR_CONNECTION_REFUSED/);
    assert.doesNotMatch(result.stderr, /"logLevel"/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("CLI selects the exception for the failed page, not another crawl page", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-page-cause-test-"));
  try {
    const docker = `#!/usr/bin/env node
console.log(JSON.stringify({ logLevel: "warn", message: "Async load headers failed", details: { type: "exception", message: "connect ECONNREFUSED", page: "https://example.com/" } }));
console.log(JSON.stringify({ logLevel: "warn", message: "Async load headers failed", details: { type: "exception", message: "getaddrinfo ENOTFOUND other.example", page: "https://other.example/" } }));
console.log(JSON.stringify({ logLevel: "warn", message: "Async load headers failed", details: { type: "exception", message: "getaddrinfo ENOTFOUND cdn.example", url: "https://cdn.example/image.png", page: "https://example.com/" } }));
console.log(JSON.stringify({ logLevel: "error", message: "Page load aborted", details: { page: "https://example.com/" } }));
process.exit(9);
`;
    await fs.writeFile(path.join(dir, "docker"), docker, { mode: 0o755 });
    const cli = path.resolve(__dirname, "../bin/otter.js");
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    const result = spawnSync(process.execPath, [cli, "capture", "https://example.com", path.join(dir, "error.wacz")], { env, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /connect ECONNREFUSED/);
    assert.doesNotMatch(result.stderr, /ENOTFOUND other\.example/);
    assert.doesNotMatch(result.stderr, /ENOTFOUND cdn\.example/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("crawl saves a partial archive and reports skipped and failed pages", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-crawl-test-"));
  try {
    for (const name of ["pages", "archive", "indexes"]) await fs.mkdir(path.join(dir, name));
    await fs.writeFile(path.join(dir, "datapackage.json"), '{"profile":"data-package","resources":[]}');
    await fs.writeFile(path.join(dir, "pages/pages.jsonl"), '{"format":"json-pages-1.0"}\n{"url":"https://example.com/","ts":"2026-01-01T00:00:00Z"}\n');
    await fs.writeFile(path.join(dir, "archive/data.warc"), "WARC fixture");
    await fs.writeFile(path.join(dir, "indexes/index.cdxj"), "CDXJ fixture");
    execFileSync("zip", ["-q", "-r", "fixture.wacz", "datapackage.json", "pages", "archive", "indexes"], { cwd: dir });
    const docker = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const value = (name) => args[args.indexOf(name) + 1];
const host = process.env.OTTER_TEST_HOST === "1";
if (value("--scopeType") !== (host ? "host" : "custom") || value("--limit") !== (host ? "7" : "50") || value("--depth") !== (host ? "0" : "5") || value("--timeLimit") !== (host ? "60" : "1800") || value("--sizeLimit") !== (host ? "2097152" : "10485760") || !args.includes("--useRobots") || !args.includes("--reportSkipped")) process.exit(2);
if (!host) {
  const include = new RegExp(value("--include"));
  if (!include.test("https://example.com/page") || include.test("https://example.com.evil/page") || include.test("http://example.com/page")) process.exit(3);
}
const mount = value("--mount");
const root = mount.slice("type=bind,source=".length, mount.indexOf(",target="));
const out = path.join(root, "collections", "otter");
fs.mkdirSync(path.join(out, "pages"), { recursive: true });
fs.mkdirSync(path.join(out, "reports"), { recursive: true });
fs.copyFileSync(process.env.OTTER_FIXTURE, path.join(out, "otter.wacz"));
fs.writeFileSync(path.join(out, "pages", "pages.jsonl"), '{"format":"json-pages-1.0"}\\n{"url":"https://example.com/","loadState":4}\\n');
fs.writeFileSync(path.join(out, "pages", "extraPages.jsonl"), '{"format":"json-pages-1.0"}\\n{"url":"https://example.com/failed","loadState":0}\\n{"url":"https://example.com/unknown"}\\n');
fs.writeFileSync(path.join(out, "reports", "skippedPages.jsonl"), '{"format":"json-pages-1.0"}\\n{"url":"https://example.com/private","reason":"robotsTxt"}\\n');
process.exit(host ? 14 : 15);
`;
    await fs.writeFile(path.join(dir, "docker"), docker, { mode: 0o755 });
    const output = path.join(dir, "result.wacz");
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, OTTER_FIXTURE: path.join(dir, "fixture.wacz") };
    const cli = path.resolve(__dirname, "../bin/otter.js");
    const run = spawnSync(process.execPath, [cli, "capture", "https://example.com", output, "--crawl"], { env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(await fs.readFile(`${output}.report.json`, "utf8"));
    assert.equal(report.stopReason, "timeLimit");
    assert.equal(report.failed[0].url, "https://example.com/failed");
    assert.equal(report.unknown[0].url, "https://example.com/unknown");
    assert.equal(report.captured, 1);
    assert.equal(report.skipped[0].reason, "robotsTxt");
    assert.match(run.stdout, /partial/i);
    const again = spawnSync(process.execPath, [cli, "capture", "https://example.com", output, "--crawl"], { env, encoding: "utf8" });
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /EEXIST/);
    const hostOutput = path.join(dir, "host.wacz");
    const hostRun = spawnSync(process.execPath, [cli, "capture", "https://example.com", hostOutput, "--crawl", "--scope", "host", "--pages", "7", "--depth", "0", "--minutes", "1", "--megabytes", "2"], { env: { ...env, OTTER_TEST_HOST: "1" }, encoding: "utf8" });
    assert.equal(hostRun.status, 0, hostRun.stderr);
    const hostReport = JSON.parse(await fs.readFile(`${hostOutput}.report.json`, "utf8"));
    assert.equal(hostReport.stopReason, "sizeLimit");
    assert.equal(hostReport.scope, "host");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("CLI capture invokes a one-page crawl and writes its archive without overwriting", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-capture-test-"));
  try {
    for (const name of ["pages", "archive", "indexes"]) await fs.mkdir(path.join(dir, name));
    await fs.writeFile(path.join(dir, "datapackage.json"), '{"profile":"data-package","resources":[]}');
    await fs.writeFile(path.join(dir, "pages/pages.jsonl"), '{"format":"json-pages-1.0"}\n{"url":"https://example.com/","ts":"2026-01-01T00:00:00Z"}\n');
    await fs.writeFile(path.join(dir, "archive/data.warc"), "WARC fixture");
    await fs.writeFile(path.join(dir, "indexes/index.cdxj"), "CDXJ fixture");
    execFileSync("zip", ["-q", "-r", "fixture.wacz", "datapackage.json", "pages", "archive", "indexes"], { cwd: dir });
    const docker = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[args.indexOf("--scopeType") + 1] !== "page" || args[args.indexOf("--limit") + 1] !== "1" || !args.includes("--generateWACZ")) process.exit(2);
const mount = args[args.indexOf("--mount") + 1];
const root = mount.slice("type=bind,source=".length, mount.indexOf(",target="));
const out = path.join(root, "collections", "otter");
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(process.env.OTTER_FIXTURE, path.join(out, "otter.wacz"));
`;
    await fs.writeFile(path.join(dir, "docker"), docker, { mode: 0o755 });
    const output = path.join(dir, "result.wacz");
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, OTTER_FIXTURE: path.join(dir, "fixture.wacz") };
    const cli = path.resolve(__dirname, "../bin/otter.js");
    const first = spawnSync(process.execPath, [cli, "capture", "https://example.com", output], { env, encoding: "utf8" });
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Archived pages: 1/);
    const second = spawnSync(process.execPath, [cli, "capture", "https://example.com", output], { env, encoding: "utf8" });
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /EEXIST/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
