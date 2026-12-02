# Otter architecture

This document describes the current implementation of Otter's command-line interface (CLI) and macOS desktop app. Both use the same capture and archive inspection code. Only the desktop app provides a graphical replay interface.

## Components

| Component | Responsibility |
| --- | --- |
| [CLI](./bin/otter.js) | Parses commands, calls the shared core, and reports results or errors. |
| [Capture](./src/core/capture.js) | Validates inputs, runs Browsertrix Crawler in Docker, inspects its output, and saves the WACZ file. |
| [Archive inspection](./src/core/archive.js) | Reads selected ZIP entries with `yauzl` and returns the manifest and page list. |
| [Electron main process](./src/desktop/main.js) | Creates windows, handles native file dialogs and inter-process communication (IPC), and coordinates capture and replay. |
| [Desktop preload](./src/desktop/preload.js) | Exposes the capture and open operations to the app's renderer through Electron's context bridge. |
| [Desktop renderer](./src/desktop/renderer.js) | Handles user actions and displays progress, results, and errors as toast notifications. |
| [Replay server](./src/core/replay-server.js) | Serves the local archive and ReplayWeb.page assets to a viewer over loopback HTTP. |
| [ReplayWeb.page](https://replayweb.page/) | Runs in Electron's Chromium-based viewer and uses a service worker to replay archived content. |

The [WACZ specification](https://specs.webrecorder.net/wacz/1.1.1/) describes the archive format. A WACZ is a ZIP package containing, among other things, Web ARChive (WARC) data, CDXJ indexes, a page list, and a data package manifest. Browsertrix creates the package; Otter does not construct WARC records or indexes itself.

## CLI process

The CLI accepts `capture <url> <output.wacz>`, optionally with `--crawl` and crawl settings, and `inspect <archive.wacz>`. It also provides help when invoked without a command or with `--help` or `-h`.

### Capture

1. The CLI passes the URL and output path to the shared capture function.
2. The capture function accepts only HTTP or HTTPS URLs without embedded credentials and requires a destination ending in `.wacz`.
3. It creates a temporary working directory next to the destination and starts Docker as a child process. Docker bind-mounts that directory at `/crawls` inside `webrecorder/browsertrix-crawler:1.15.0`.
4. By default, Browsertrix runs with page scope and a limit of one page. In crawl mode, Otter supplies the selected scope, page count, depth, time, and WARC size limits, enables robots.txt handling and skipped-page reporting, and treats HTTP 4xx/5xx responses as failed pages. Both modes enable WACZ generation and use a collection named `otter`. Browsertrix uses a separate automated browser to capture pages and their resources.
5. After Docker exits successfully, Otter expects `collections/otter/otter.wacz` inside the working directory. It inspects the archive and requires at least one page entry.
6. For a crawl, Otter reads Browsertrix's seed pages, extra pages, and skipped-page report to create a JSON sidecar at `<archive.wacz>.report.json`. The report records limits, the stop reason, and failed, skipped, and unknown page outcomes. Otter copies the archive and writes the report without overwriting existing files, then removes the temporary directory. The CLI prints the saved paths and a summary.

The copy happens after the crawl, so an existing destination or report can cause a failure after capture has completed. The desktop checks for these collisions before capture and prompts for another name, but a file can still appear during capture; in that case, Otter prompts again and restarts the capture if the user chooses another name. Browsertrix exit codes for time and size limits are accepted only in crawl mode; Otter attempts to save the resulting archive as partial and reports failure if it cannot inspect it. For other nonzero Docker exits, Otter summarizes error messages and any preceding page-level exception diagnostic from the last 8,192 characters of process output, or shows other available diagnostics if there are no structured errors. On failure, Otter attempts to remove the temporary directory. Successful completion does not prove that every resource was captured.

The default crawl scope matches the seed's origin for discovered links; host scope uses Browsertrix's normalization of scheme and `www` variants. Browsertrix can follow a seed redirect outside the selected scope before checking it, and page resources can be requested from other hosts. Scope is not a strict network boundary. Page, time, and WARC size limits are crawler limits rather than guarantees on final file size or elapsed wall time.

Docker Desktop must be running, and Docker must be able to access the working directory. The image may need to be downloaded on first use. Otter invokes `docker run` directly; it does not use a Compose file.

### Inspect

1. The CLI passes a local archive path to the shared inspection function.
2. The function opens the ZIP and scans its entries. It requires `datapackage.json`, `pages/pages.jsonl`, a conventionally named WARC file under `archive/`, and a conventionally named CDX or CDXJ index under `indexes/`.
3. It reads and parses the manifest and JSON Lines page list. Each of those two metadata files is limited to 16 MiB. If the first page-list object identifies a `json-pages-` format, it is treated as a header and removed from the returned pages.
4. The CLI prints an object containing `manifest` and `pages` as formatted JSON. Errors go to standard error and set a nonzero exit code.

Inspection checks basic structure and JSON syntax, not full WACZ conformance. It does not validate the manifest's version or resource hashes, page fields, WARC records, index contents, or index offsets. The CLI does not replay archives.

## Desktop process

### Startup and process boundaries

Electron starts [main.js](./src/desktop/main.js), which creates the main window and loads [index.html](./src/desktop/index.html). The main window uses a sandboxed renderer, context isolation, and disabled Node integration. Its [preload script](./src/desktop/preload.js) exposes archive opening, capture-folder selection, capture cancellation, and capture operations, which send IPC requests to the main process.

The main process checks that each IPC request came from the main window. The main window denies new windows and prevents navigation away from the app. Renderer code does not invoke Docker or access the filesystem directly.

### Capture from the desktop app

1. The user enters a URL, optionally selects crawl mode and limits, and starts capture. The main process opens a native folder picker.
2. After folder selection, the renderer asks for an archive filename. The main process validates the filename and checks for existing archives and crawl reports. If a file exists, the renderer asks for another name without starting capture.
3. If the user cancels, the selected folder is cleared and no capture starts. Otherwise, the renderer shows a progress toast and the main process calls the same capture function as the CLI. Overlapping capture requests are rejected.
4. On completion, the main process returns the saved file name and page count, and a report summary for crawls. The renderer removes the progress toast and shows the result or error.
5. Capture does not automatically open the archive. The user selects **Choose a WACZ file** to replay it.

Progress toasts remain until the operation completes or the user dismisses them. Error toasts remain until dismissed. Other result toasts expire after five seconds, with dismissal paused while the toast is hovered or focused.

### Open and replay an archive

1. The renderer requests an archive through the preload bridge. The main process opens a native file dialog; cancellation returns without opening a viewer.
2. The main process runs the shared inspection function. If inspection succeeds, it opens the archive file and starts a replay server on an operating-system-assigned port bound to `127.0.0.1`.
3. The server serves an HTML page containing a `<replay-web-page>` component, the locally installed ReplayWeb.page UI and service worker, and the archive at a path containing a randomly generated token.
4. The server supports single HTTP byte-range requests for the archive. This allows the replay system to request portions of the WACZ rather than requiring Otter's server to send the entire file for every resource.
5. Electron opens a separate viewer window with its own in-memory session partition, sandbox, context isolation, and no Node integration. ReplayWeb.page registers its service worker and renders archived pages within Chromium.
6. The viewer session allows requests to its replay-server origin and `blob:` and `data:` URLs. Otter cancels other network requests and denies new windows. Missing resources cannot be retrieved from the live web through this viewer session.
7. When the viewer closes, Otter closes its replay server and archive file. Multiple archives can be opened in separate viewer windows.

The random archive path and loopback binding reduce exposure, but the server is available locally while the viewer is open. The viewer's restrictions are not a guarantee that untrusted archives are safe.

## Data and failure boundaries

- **Capture:** The browser inside Docker accesses the live site. Single-page mode remains the default; crawl mode follows discovered links subject to scope and limits. Neither mode records an interactive session. Dynamic content, authenticated content, streams, browser state, and resources blocked or loaded later can be missing.
- **Storage:** The destination WACZ remains on disk; the working directory is removed after the capture attempt. Archives can contain sensitive site responses.
- **Replay:** ReplayWeb.page reads the local WACZ through the loopback server and reconstructs pages from archived data. Live services and pages outside the archive may not work, and the network restriction can further limit replay.
- **Errors:** CLI errors are printed to standard error. Desktop errors are displayed in persistent toasts. Crawl reports describe page outcomes, not per-resource capture completeness.
- **Distribution:** The macOS packaging script produces an unsigned app; signing and notarization are not configured. See the [README](./README.md) for requirements, installation, and additional limitations.

## Verification

The [test suite](./test/) covers URL and destination checks, basic archive inspection, byte-range parsing, and renderer notifications. The CLI capture test substitutes a simulated Docker executable and a ZIP fixture; it does not verify a real Browsertrix capture or WACZ conformance. The tests do not exercise an Electron replay window or an end-to-end live capture.
