"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("otter", {
  open: () => ipcRenderer.invoke("open-archive"),
  chooseCaptureFolder: () => ipcRenderer.invoke("choose-capture-folder"),
  cancelCapture: () => ipcRenderer.invoke("cancel-capture"),
  capture: (url, options, filename) => ipcRenderer.invoke("capture-page", url, options, filename)
});
