"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const desktop = path.join(__dirname, "../src/desktop");

function createRenderer(otter) {
  const dom = new JSDOM(fs.readFileSync(path.join(desktop, "index.html"), "utf8"), {
    runScripts: "outside-only"
  });
  dom.window.otter = { chooseCaptureFolder: async () => "/chosen/folder", cancelCapture: async () => {}, ...otter };
  dom.window.eval(fs.readFileSync(path.join(desktop, "renderer.js"), "utf8"));
  return dom;
}

async function beginCapture(dom) {
  const { document, Event } = dom.window;
  document.querySelector("#capture-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await new Promise(setImmediate);
  document.querySelector("#capture-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

test("capture chooses a folder before asking for an archive name", async () => {
  let captured = false;
  const dom = createRenderer({
    chooseCaptureFolder: async () => "/chosen/folder",
    capture: async () => { captured = true; }
  });
  try {
    const { document, Event } = dom.window;
    document.querySelector("#url").value = "https://example.com/";
    document.querySelector("#capture-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise(setImmediate);
    assert.equal(captured, false);
    assert.equal(document.querySelector("#archive-name").value, "archive.wacz");
    assert.equal(document.activeElement, document.querySelector("#archive-name"));
  } finally {
    dom.window.close();
  }
});

test("a filename collision keeps the prompt open and accepts a new name", async () => {
  const names = [];
  const dom = createRenderer({
    capture: async (_url, _options, filename) => {
      names.push(filename);
      return names.length === 1
        ? { conflict: "archive.wacz", captureStarted: false }
        : { name: filename, pages: 1 };
    }
  });
  try {
    const { document, Event } = dom.window;
    document.querySelector("#url").value = "https://example.com/";
    await beginCapture(dom);
    await new Promise(setImmediate);
    const name = document.querySelector("#archive-name");
    assert.equal(document.querySelector("#archive-name-options").hidden, false);
    assert.match(document.querySelector("#archive-name-error").textContent, /already exists/);
    assert.equal(name.getAttribute("aria-invalid"), "true");
    assert.equal(document.activeElement, name);
    name.value = "another.wacz";
    document.querySelector("#capture-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise(setImmediate);
    assert.deepEqual(names, ["archive.wacz", "another.wacz"]);
    assert.equal(document.querySelector("#archive-name-options").hidden, true);
    assert.match(document.querySelector("#toast-region").textContent, /Saved another\.wacz/);
  } finally {
    dom.window.close();
  }
});

test("repeated form submissions do not start overlapping captures", async () => {
  let captures = 0;
  let finish;
  const dom = createRenderer({
    capture: () => { captures++; return new Promise((resolve) => { finish = resolve; }); }
  });
  try {
    const { document, Event } = dom.window;
    document.querySelector("#url").value = "https://example.com/";
    await beginCapture(dom);
    document.querySelector("#capture-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(captures, 1);
    finish({ name: "archive.wacz", pages: 1 });
    await new Promise(setImmediate);
  } finally {
    dom.window.close();
  }
});

test("capture cannot start while filename entry is being canceled", async () => {
  let captures = 0;
  let finishCancel;
  const dom = createRenderer({
    cancelCapture: () => new Promise((resolve) => { finishCancel = resolve; }),
    capture: async () => { captures++; return { name: "archive.wacz", pages: 1 }; }
  });
  try {
    const { document, Event } = dom.window;
    document.querySelector("#url").value = "https://example.com/";
    document.querySelector("#capture-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise(setImmediate);
    document.querySelector("#cancel-archive").click();
    document.querySelector("#capture-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(captures, 0);
    finishCancel();
    await new Promise(setImmediate);
    assert.equal(document.activeElement, document.querySelector("#capture-button"));
  } finally {
    dom.window.close();
  }
});

test("capture displays a persistent progress toast followed by a dismissible success toast", async () => {
  let finish;
  let settings;
  const dom = createRenderer({ capture: (url, options) => {
    settings = options;
    return new Promise((resolve) => { finish = resolve; });
  } });
  try {
    const { document } = dom.window;
    document.querySelector("#url").value = "https://example.com/";
    await beginCapture(dom);
    assert.equal(settings.mode, "page");
    assert.equal(document.querySelector("#crawl-options").disabled, true);
    assert.match(document.querySelector("#toast-region").textContent, /Capturing page/);
    assert.equal(document.querySelector("#capture-button").disabled, true);
    finish({ name: "example.wacz", pages: 1 });
    await new Promise(setImmediate);
    assert.match(document.querySelector("#toast-region").textContent, /Saved example\.wacz/);
    assert.doesNotMatch(document.querySelector("#toast-region").textContent, /Capturing page/);
    assert.equal(document.querySelector("#capture-button").disabled, false);
    document.querySelector("#toast-region button").click();
    assert.equal(document.querySelector("#toast-region").textContent, "");
  } finally {
    dom.window.close();
  }
});

test("errors remain visible while successful notifications expire", async () => {
  const dom = createRenderer({
    capture: async () => { throw new Error("Docker is unavailable"); },
    open: async () => ({ name: "example.wacz", pages: 1 })
  });

  try {
    const { document } = dom.window;
    const timers = new Map();
    let nextTimer = 0;
    dom.window.setTimeout = (callback) => {
      timers.set(++nextTimer, callback);
      return nextTimer;
    };
    dom.window.clearTimeout = (id) => timers.delete(id);
    await beginCapture(dom);
    document.querySelector("#open-button").click();
    await new Promise(setImmediate);
    const region = document.querySelector("#toast-region");
    assert.match(region.textContent, /Capture failed: Docker is unavailable/);
    assert.match(region.textContent, /Opened example\.wacz/);
    for (const callback of [...timers.values()]) callback();
    assert.match(region.textContent, /Capture failed: Docker is unavailable/);
    assert.doesNotMatch(region.textContent, /Opened example\.wacz/);
    region.querySelector("button").focus();
    region.querySelector("button").click();
    assert.equal(document.activeElement, document.querySelector("#capture-button"));
  } finally {
    dom.window.close();
  }
});

test("a success toast waits until focus leaves before expiring", async () => {
  const dom = createRenderer({ open: async () => ({ name: "example.wacz", pages: 1 }) });
  try {
    const { document } = dom.window;
    const timers = new Map();
    let nextTimer = 0;
    dom.window.setTimeout = (callback) => {
      timers.set(++nextTimer, callback);
      return nextTimer;
    };
    dom.window.clearTimeout = (id) => timers.delete(id);
    document.querySelector("#open-button").click();
    await new Promise(setImmediate);
    document.querySelector("#toast-region button").focus();
    assert.equal(timers.size, 0);
    document.querySelector("#url").focus();
    assert.equal(timers.size, 1);
    [...timers.values()][0]();
    assert.equal(document.querySelector("#toast-region").textContent, "");
  } finally {
    dom.window.close();
  }
});

test("crawl mode passes the selected limits and displays the saved report summary", async () => {
  let received;
  const dom = createRenderer({
    capture: async (url, options) => {
      received = { url, options };
      return { name: "site.wacz", pages: 4, reportName: "site.wacz.report.json",
        report: { captured: 4, failed: [{ url: "https://example.com/broken" }], skipped: [], unknown: [], stopReason: "timeLimit" } };
    }
  });
  try {
    const { document, Event } = dom.window;
    document.querySelector("#url").value = "https://example.com/";
    document.querySelector("#capture-mode").value = "crawl";
    document.querySelector("#capture-mode").dispatchEvent(new Event("change"));
    document.querySelector("#crawl-pages").value = "8";
    await beginCapture(dom);
    await new Promise(setImmediate);
    assert.equal(received.options.mode, "crawl");
    assert.equal(received.options.pages, 8);
    assert.equal(received.options.depth, 5);
    assert.match(document.querySelector("#crawl-report").textContent, /timeLimit/);
    assert.match(document.querySelector("#crawl-report").textContent, /site\.wacz\.report\.json/);
  } finally {
    dom.window.close();
  }
});
