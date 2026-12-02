"use strict";

const { app, BrowserWindow, dialog, ipcMain, session } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { capture } = require("../core/capture");
const { inspectArchive } = require("../core/archive");
const { startReplayServer } = require("../core/replay-server");

let mainWindow;
const viewers = new Set();
let busy = false;
let captureDirectory = null;

async function existingFile(filePath) {
  try {
    await fs.lstat(filePath);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function viewArchive(filePath) {
  const info = await inspectArchive(filePath);
  const server = await startReplayServer(filePath);
  const partition = `otter-replay-${randomUUID()}`;
  const replaySession = session.fromPartition(partition);
  const allowedOrigin = new URL(server.url).origin;
  replaySession.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = new URL(details.url);
      callback({ cancel: !["blob:", "data:"].includes(url.protocol) && url.origin !== allowedOrigin });
    } catch {
      callback({ cancel: true });
    }
  });
  const window = new BrowserWindow({
    width: 1280, height: 850, title: `Otter - ${path.basename(filePath)}`,
    webPreferences: { partition, nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.on("closed", () => {
    viewers.delete(window);
    server.close().catch((error) => console.error("Could not close replay server:", error));
  });
  viewers.add(window);
  try {
    await window.loadURL(server.url);
  } catch (error) {
    window.close();
    throw error;
  }
  return { pages: info.pages.length, name: path.basename(filePath) };
}

app.whenReady().then(() => {
  mainWindow = new BrowserWindow({
    width: 960, height: 720, minWidth: 580, minHeight: 600, title: "Otter",
    webPreferences: { preload: path.join(__dirname, "preload.js"), nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  mainWindow.loadFile(path.join(__dirname, "index.html"));

  ipcMain.handle("open-archive", async (event) => {
    if (event.sender !== mainWindow.webContents) throw new Error("Unauthorized request.");
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: "Open a web archive", properties: ["openFile"],
      filters: [{ name: "Web archives", extensions: ["wacz"] }]
    });
    if (selection.canceled) return null;
    return viewArchive(selection.filePaths[0]);
  });
  ipcMain.handle("choose-capture-folder", async (event) => {
    if (event.sender !== mainWindow.webContents) throw new Error("Unauthorized request.");
    if (busy) throw new Error("A capture is already in progress.");
    busy = true;
    try {
      captureDirectory = null;
      const selection = await dialog.showOpenDialog(mainWindow, {
        title: "Choose a folder for the web archive",
        properties: ["openDirectory", "createDirectory"]
      });
      if (selection.canceled) return null;
      captureDirectory = path.resolve(selection.filePaths[0]);
      return captureDirectory;
    } finally {
      busy = false;
    }
  });
  ipcMain.handle("cancel-capture", async (event) => {
    if (event.sender !== mainWindow.webContents) throw new Error("Unauthorized request.");
    if (busy) throw new Error("A capture is already in progress.");
    captureDirectory = null;
  });
  ipcMain.handle("capture-page", async (event, url, options, filename) => {
    if (event.sender !== mainWindow.webContents) throw new Error("Unauthorized request.");
    if (busy) throw new Error("A capture is already in progress.");
    if (!captureDirectory) throw new Error("Choose a destination folder first.");
    if (typeof filename !== "string" || filename !== filename.trim() ||
        /[\\/\0]/.test(filename) || !filename.toLowerCase().endsWith(".wacz")) {
      throw new Error("Enter a filename ending in .wacz without path separators.");
    }
    busy = true;
    try {
      const destination = path.join(captureDirectory, filename);
      const report = `${destination}.report.json`;
      const conflict = await existingFile(destination) ? destination :
        options?.mode === "crawl" && await existingFile(report) ? report : null;
      if (conflict) return { conflict: path.basename(conflict), captureStarted: false };
      let result;
      try {
        result = await capture(url, destination, options);
      } catch (error) {
        const collisionPath = error.dest || error.path;
        if (error.code === "EEXIST" && [destination, report].includes(collisionPath)) {
          return { conflict: path.basename(collisionPath), captureStarted: true };
        }
        throw error;
      }
      captureDirectory = null;
      return { name: path.basename(result.path), pages: result.pages.length,
        report: result.report, reportName: result.reportPath && path.basename(result.reportPath) };
    } catch (error) {
      captureDirectory = null;
      throw error;
    } finally {
      busy = false;
    }
  });
}).catch((error) => {
  console.error("Otter failed to start:", error);
  app.quit();
});

app.on("window-all-closed", () => app.quit());
