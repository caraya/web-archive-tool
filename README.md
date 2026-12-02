# Otter

Otter captures a single web page or crawls linked pages as a WACZ archive and opens WACZ files in an Electron window. Capture uses [Browsertrix Crawler](https://crawler.docs.browsertrix.com/), and replay uses [ReplayWeb.page](https://replayweb.page/). Browsertrix generates the WARC, CDXJ index, pages list, and WACZ package; see the [WACZ 1.1.1 specification](https://specs.webrecorder.net/wacz/1.1.1/).

For the CLI and desktop workflows, see [architecture.md](./architecture.md).

## Requirements

- macOS for the desktop app. The CLI uses Node.js 22 or later; Node 26 LTS was used for the automated tests.
- Docker Desktop running for capture. The first capture downloads the `webrecorder/browsertrix-crawler:1.15.0` image. Docker must be able to bind-mount the output directory.
- Network access to install dependencies and capture pages. Replay uses locally installed assets.

ReplayWeb.page 2.5.5 declares support for Node `>=22 <25`, so `npm install` reports an `EBADENGINE` warning on Node 26. Otter uses its prebuilt browser assets rather than its Node API, but the upstream project has not declared Node 26 support. The warning remains until that dependency is updated or replaced; it is not fixed by Otter's own Node requirement. Node 24 avoids this warning. If npm's `engine-strict` setting is enabled, installation on Node 26 fails instead of warning.

## Install and run

```sh
npm install
npm start
```

In the desktop app, enter a URL and select **Capture page**, choose a destination folder, and enter a new `.wacz` filename. Otter does not overwrite an existing archive or crawl report; choose another name if prompted. To crawl linked pages instead, choose **Crawl linked pages**, adjust the limits, and select **Crawl site**. To view an archive, select **Choose a WACZ file**. The viewer opens in a separate window. The desktop app and its capture process are not yet packaged or signed for distribution by default.

## CLI

```sh
node bin/otter.js capture https://example.com/ example.wacz
node bin/otter.js capture https://example.com/ site.wacz --crawl --scope origin --pages 50 --depth 5 --minutes 30 --megabytes 10
node bin/otter.js inspect example.wacz
```

`capture` does not overwrite existing files. `inspect` prints the package manifest and page list as JSON; it checks for the required basic files but is **not** a full WACZ validator and does not verify hashes, WARC records, or CDXJ offsets. A successful capture means a package and at least one page entry were produced, not that every resource was captured successfully.

Single-page capture remains the default. In crawl mode, defaults are 50 pages, link depth 5 (the seed is depth 0), 30 minutes, and 10 MiB of WARC data. Override them with the options shown above. Page count includes the seed. Time and size are Browsertrix soft limits, not hard caps on elapsed wall time or final archive and disk usage. If a limit stops the crawl, Otter saves an available valid partial WACZ and marks it partial; if no usable WACZ was produced, capture fails.

The default `origin` scope filters discovered page URLs by the seed's scheme, host, and port. `--scope host` uses Browsertrix's host scope, which also treats HTTP/HTTPS and `www` variants as equivalent. **Scope is not a strict network boundary:** Browsertrix may follow seed redirects outside the selected origin, and pages can load resources from other hosts. Crawl mode enables Browsertrix's `robots.txt` handling and skipped-page report; this checks page URL disallows, not all site terms or resource requests. Check site policies and permissions before crawling.

For each crawl, Otter saves a JSON report beside the archive at `<archive.wacz>.report.json` and shows a summary. It includes the stop reason, settings, and URLs reported as failed, skipped, or having unknown outcomes. Skipped reasons are provided by Browsertrix and may not cover every undiscovered link or missing resource. Neither the archive nor the report is overwritten; choose new names if either already exists.

Run `npm test` for the automated tests. Run `npm run package:mac` on macOS to create an unsigned app under `dist/`. Signing, notarization, and a distributable installer are not configured. Otter is not distributed through the Mac App Store, and macOS Gatekeeper may prevent the unsigned, unnotarized app from opening.

## Limitations and safety

- Capture starts a fresh, automated browser with one seed. Single-page mode does not follow links; crawl mode follows discovered links within the selected scope and limits. Neither mode records an interactive session, imports an existing browser profile, or logs in on your behalf.
- Resources blocked by the site, the browser, robots restrictions, network failures, timeouts, bot detection, or Brave Shields may be missing. Content requiring login, user input, scrolling, delayed loading, or other interactions can be incomplete. The crawler may perform its own automated behaviors; this is not a pixel-perfect snapshot.
- Live APIs, forms, WebSockets, server-side behavior, DRM-protected media, streaming content, service workers, browser extensions, cookies, local storage, and application state may not be fully captured or reproducible. Archived links may lead to pages that were not captured.
- Crawl reports list page outcomes, not a detailed per-resource completeness report. Review saved pages in the viewer; missing content is not necessarily reported as a capture failure.
- ReplayWeb.page supports many WACZ archives made by other tools, but not every archive or web application is guaranteed to replay correctly. Otter's inspection requires a manifest, page list, WARC, and CDX/CDXJ file with conventional extensions, and limits each metadata file to 16 MiB. Remote WACZ URLs and ZIP64 interoperability have not been verified.
- Replay runs in a separate sandboxed Electron window. Otter blocks that window's external network requests and new windows, so missing resources cannot be fetched from the live web and some archived functionality will not work. The local replay server listens on loopback while a viewer is open. Do not treat this isolation as a guarantee that untrusted archives are safe.
- Archives can contain personal or confidential material and site responses. Store and share them carefully. Only capture content you have permission to access and preserve.
- Docker runs a separate browser from the Chromium instance used for Electron replay. Capture needs Docker Desktop and internet access; there is no offline capture, progress percentage, cancellation button, multiple-seed capture, or resumable crawl.

## Licensing

ReplayWeb.page and Browsertrix Crawler are AGPL-3.0-or-later software. Review their licenses and corresponding-source obligations before distributing Otter or a derived application.
