"use strict";

const form = document.querySelector("#capture-form");
const url = document.querySelector("#url");
const toastRegion = document.querySelector("#toast-region");
const captureButton = document.querySelector("#capture-button");
const openButton = document.querySelector("#open-button");
const mode = document.querySelector("#capture-mode");
const crawlOptions = document.querySelector("#crawl-options");
const crawlReport = document.querySelector("#crawl-report");
const archiveOptions = document.querySelector("#archive-name-options");
const archiveFolder = document.querySelector("#archive-folder");
const archiveName = document.querySelector("#archive-name");
const archiveNameError = document.querySelector("#archive-name-error");
const saveArchive = document.querySelector("#save-archive");
const cancelArchive = document.querySelector("#cancel-archive");
let choosingFolder = false;
let capturing = false;
let canceling = false;

mode.addEventListener("change", () => {
  const enabled = mode.value === "crawl";
  crawlOptions.hidden = !enabled;
  crawlOptions.disabled = !enabled;
  captureButton.textContent = enabled ? "Crawl site" : "Capture page";
});

function showToast(message, { persistent = false, returnFocus } = {}) {
  const toast = document.createElement("div");
  toast.className = "toast";
  const text = document.createElement("p");
  text.textContent = message;
  const dismissButton = document.createElement("button");
  dismissButton.type = "button";
  dismissButton.className = "toast-dismiss";
  dismissButton.setAttribute("aria-label", "Dismiss notification");
  dismissButton.textContent = "Close";
  toast.append(text, dismissButton);
  toastRegion.prepend(toast);

  let timer;
  let hovered = false;
  const dismiss = () => {
    window.clearTimeout(timer);
    const hadFocus = toast.contains(document.activeElement);
    toast.remove();
    if (hadFocus) (returnFocus.disabled ? url : returnFocus).focus();
  };
  const scheduleDismiss = () => {
    window.clearTimeout(timer);
    if (!persistent && !hovered && !toast.contains(document.activeElement)) {
      timer = window.setTimeout(dismiss, 5000);
    }
  };
  dismissButton.addEventListener("click", dismiss);
  toast.addEventListener("mouseenter", () => { hovered = true; window.clearTimeout(timer); });
  toast.addEventListener("mouseleave", () => { hovered = false; scheduleDismiss(); });
  toast.addEventListener("focusin", () => window.clearTimeout(timer));
  toast.addEventListener("focusout", (event) => {
    if (!toast.contains(event.relatedTarget)) scheduleDismiss();
  });
  scheduleDismiss();
  return dismiss;
}

function closeArchiveOptions() {
  archiveOptions.hidden = true;
  archiveOptions.disabled = true;
  archiveNameError.textContent = "";
  archiveName.removeAttribute("aria-invalid");
  captureButton.hidden = false;
  captureButton.type = "submit";
  captureButton.disabled = false;
  captureButton.focus();
}

cancelArchive.addEventListener("click", async () => {
  if (capturing || canceling) return;
  canceling = true;
  archiveOptions.disabled = true;
  try {
    await window.otter.cancelCapture();
    closeArchiveOptions();
  } catch (error) {
    archiveOptions.disabled = false;
    cancelArchive.focus();
    showToast(`Could not cancel capture: ${error.message}`, { persistent: true, returnFocus: cancelArchive });
  } finally {
    canceling = false;
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (choosingFolder || capturing || canceling) return;
  if (archiveOptions.hidden) {
    choosingFolder = true;
    captureButton.disabled = true;
    try {
      const folder = await window.otter.chooseCaptureFolder();
      if (folder === null) {
        captureButton.disabled = false;
        captureButton.focus();
        return;
      }
      archiveFolder.textContent = `Folder: ${folder}`;
      archiveName.value = "archive.wacz";
      archiveOptions.hidden = false;
      archiveOptions.disabled = false;
      captureButton.hidden = true;
      captureButton.type = "button";
      archiveName.focus();
    } catch (error) {
      captureButton.disabled = false;
      showToast(`Could not choose a folder: ${error.message}`, { persistent: true, returnFocus: captureButton });
    } finally {
      choosingFolder = false;
    }
    return;
  }
  const filename = archiveName.value.trim();
  if (!filename || /[\\/\0]/.test(filename) || !filename.toLowerCase().endsWith(".wacz")) {
    archiveNameError.textContent = "Enter a filename ending in .wacz without path separators.";
    archiveName.setAttribute("aria-invalid", "true");
    archiveName.focus();
    return;
  }
  archiveNameError.textContent = "";
  archiveName.removeAttribute("aria-invalid");
  capturing = true;
  archiveOptions.disabled = true;
  crawlReport.hidden = true;
  crawlReport.textContent = "";
  const isCrawl = mode.value === "crawl";
  const options = isCrawl ? {
    mode: "crawl", scope: document.querySelector("#crawl-scope").value,
    pages: Number(document.querySelector("#crawl-pages").value),
    depth: Number(document.querySelector("#crawl-depth").value),
    minutes: Number(document.querySelector("#crawl-minutes").value),
    megabytes: Number(document.querySelector("#crawl-megabytes").value)
  } : { mode: "page" };
  const dismissProgress = showToast(isCrawl ? "Crawling site. This may take a while." : "Capturing page. This may take a few minutes.", { persistent: true, returnFocus: saveArchive });
  try {
    const result = await window.otter.capture(url.value, options, filename);
    if (result?.conflict) {
      archiveOptions.disabled = false;
      archiveNameError.textContent = `${result.conflict} already exists. Choose a different filename.${result.captureStarted ? " Capture will start again." : ""}`;
      archiveName.setAttribute("aria-invalid", "true");
      archiveName.focus();
      return;
    }
    if (result?.report) {
      const report = result.report;
      crawlReport.hidden = false;
      crawlReport.textContent = `Crawl ${report.stopReason}: ${report.captured} captured, ${report.failed.length} failed, ${report.skipped.length} skipped, ${report.unknown.length} unknown. Details saved to ${result.reportName} beside the archive.`;
    }
    closeArchiveOptions();
    showToast(result ? `Saved ${result.name}${result.report && result.report.stopReason !== "completed" ? ` (partial: ${result.report.stopReason})` : ""}. Open it to review the capture.` : "Capture canceled.", { returnFocus: captureButton });
  } catch (error) {
    closeArchiveOptions();
    showToast(`Capture failed: ${error.message}`, { persistent: true, returnFocus: captureButton });
  } finally {
    capturing = false;
    dismissProgress();
  }
});

openButton.addEventListener("click", async () => {
  openButton.disabled = true;
  const dismissProgress = showToast("Opening archive.", { persistent: true, returnFocus: openButton });
  try {
    const result = await window.otter.open();
    showToast(result ? `Opened ${result.name} with ${result.pages} page(s).` : "Opening archive canceled.", { returnFocus: openButton });
  } catch (error) {
    showToast(`Could not open archive: ${error.message}`, { persistent: true, returnFocus: openButton });
  } finally {
    openButton.disabled = false;
    dismissProgress();
  }
});
