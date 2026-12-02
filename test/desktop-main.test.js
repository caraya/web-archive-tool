"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

async function withDesktop({ folder, capture }, run) {
  const originalLoad = Module._load;
  const handlers = new Map();
  const windows = [];
  class BrowserWindow {
    constructor() {
      this.webContents = { setWindowOpenHandler() {}, on() {} };
      windows.push(this);
    }
    loadFile() {}
  }
  const electron = {
    app: { whenReady: () => Promise.resolve(), on() {}, quit() {} },
    BrowserWindow,
    dialog: {
      showOpenDialog: async () => ({ canceled: !folder, filePaths: folder ? [folder] : [] })
    },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    session: {}
  };
  try {
    Module._load = function (request, parent, isMain) {
      if (request === "electron") return electron;
      if (request === "../core/capture" && parent.filename.endsWith("/src/desktop/main.js")) {
        return { capture };
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    require("../src/desktop/main");
    await new Promise(setImmediate);
    const handler = handlers.get("capture-page");
    await run({ handler, handlers, sender: windows[0].webContents });
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve("../src/desktop/main")];
  }
}

test("desktop rejects an existing name after selecting a folder", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-desktop-name-test-"));
  try {
    const existing = path.join(dir, "existing.wacz");
    let captured = false;
    await fs.writeFile(existing, "original archive");
    await withDesktop({ folder: dir, capture: async () => { captured = true; } },
      async ({ handler, handlers, sender }) => {
        const chooseFolder = handlers.get("choose-capture-folder");
        assert.equal(typeof chooseFolder, "function");
        assert.equal(await chooseFolder({ sender }), dir);
        const result = await handler({ sender }, "https://example.com", { mode: "page" }, "existing.wacz");
        assert.equal(result.conflict, "existing.wacz");
        assert.equal(captured, false);
      });
    assert.equal(await fs.readFile(existing, "utf8"), "original archive");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("desktop rejects path traversal in archive names", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-desktop-name-validation-test-"));
  try {
    let captured = false;
    await withDesktop({ folder: dir, capture: async () => { captured = true; } },
      async ({ handler, handlers, sender }) => {
        await handlers.get("choose-capture-folder")({ sender });
        await assert.rejects(handler({ sender }, "https://example.com", { mode: "page" }, "../outside.wacz"), /without path separators/);
        assert.equal(captured, false);
      });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("desktop accepts a different name after an archive conflict", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-desktop-save-test-"));
  try {
    const existing = path.join(dir, "existing.wacz");
    const available = path.join(dir, "available.wacz");
    const captures = [];
    await fs.writeFile(existing, "original archive");
    await withDesktop({
      folder: dir,
      capture: async (_url, filePath) => {
        captures.push(filePath);
        return { path: filePath, pages: [{}] };
      }
    }, async ({ handler, handlers, sender }) => {
      await handlers.get("choose-capture-folder")({ sender });
      const conflict = await handler({ sender }, "https://example.com", { mode: "page" }, "existing.wacz");
      assert.equal(conflict.conflict, "existing.wacz");
      const result = await handler({ sender }, "https://example.com", { mode: "page" }, "available.wacz");
      assert.deepEqual(captures, [available]);
      assert.equal(result.name, "available.wacz");
    });
    assert.equal(await fs.readFile(existing, "utf8"), "original archive");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("desktop handles an archive created while capture is running", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-desktop-race-test-"));
  try {
    const first = path.join(dir, "first.wacz");
    const second = path.join(dir, "second.wacz");
    const captures = [];
    await withDesktop({
      folder: dir,
      capture: async (_url, filePath) => {
        captures.push(filePath);
        if (filePath === first) {
          await fs.writeFile(first, "other archive");
          throw Object.assign(new Error("destination exists"), { code: "EEXIST", dest: first });
        }
        return { path: filePath, pages: [{}] };
      }
    }, async ({ handler, handlers, sender }) => {
      await handlers.get("choose-capture-folder")({ sender });
      const conflict = await handler({ sender }, "https://example.com", { mode: "page" }, "first.wacz");
      assert.deepEqual(conflict, { conflict: "first.wacz", captureStarted: true });
      const result = await handler({ sender }, "https://example.com", { mode: "page" }, "second.wacz");
      assert.deepEqual(captures, [first, second]);
      assert.equal(result.name, "second.wacz");
    });
    assert.equal(await fs.readFile(first, "utf8"), "other archive");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("desktop protects an existing crawl report and allows cancellation", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-desktop-report-test-"));
  try {
    const output = path.join(dir, "site.wacz");
    const report = `${output}.report.json`;
    let captured = false;
    await fs.writeFile(report, "original report");
    await withDesktop({
      folder: dir,
      capture: async () => { captured = true; }
    }, async ({ handler, handlers, sender }) => {
      await handlers.get("choose-capture-folder")({ sender });
      const result = await handler({ sender }, "https://example.com", { mode: "crawl" }, "site.wacz");
      assert.deepEqual(result, { conflict: "site.wacz.report.json", captureStarted: false });
      assert.equal(captured, false);
      await handlers.get("cancel-capture")({ sender });
      await assert.rejects(handler({ sender }, "https://example.com", { mode: "crawl" }, "new.wacz"), /Choose a destination folder/);
    });
    assert.equal(await fs.readFile(report, "utf8"), "original report");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
