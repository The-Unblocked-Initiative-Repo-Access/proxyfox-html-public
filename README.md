<div align="center">

<img src="icons/icon-512.png" alt="Proxyfox logo" width="140">

# Proxyfox

The real Firefox, running inside a browser tab, connected through WISP relays.

[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/przyfox)

[Features](#features) / [Options](#options) / [Host it](#host-it) / [Build the loader](#build-the-loader) / [Privacy and security](#privacy-and-security) / [License](#license)

Made by CodedbyZach, zaka13alt and cdrlol

<a href="https://github.com/The-Unblocked-Initiative-Repo-Access/GoldenUB/tree/main"><img src="https://cdn.jsdelivr.net/gh/The-Unblocked-Initiative-Repo-Access/GoldenUB@main/GoldenUB.gif" width="88" height="31" alt="Powered by GoldenUB"></a>

</div>

---

`proxyfox.html` is one HTML file that runs the real Firefox (the Gecko engine and the Firefox
interface, compiled to WebAssembly by HeyPuter/firefox-wasm) inside a browser tab. Websites load
through WISP relays.

## Features

- **Starts by itself:** the page shows a loading bar, then opens Firefox as soon as it is ready,
  with the launch page (updates, credits, licenses) as a window over it. `?autostart=0` shows the
  launch page with a Launch button instead.
- **Relay race:** every relay is tried at once, and the first one that completes a real HTTPS
  connection is used. Relays that answered recently are tried first. Firefox starts while the race
  runs.
- **Later launches are faster:** the unpacked engine can be kept on the device.
- **Updates:** Check for updates and Update now on the launch page; the loader updates its copy by
  itself.
- **Beta updates:** a switch at the bottom of the launch page (in copies opened through the loader). On, you get new builds as soon as
  they're made; off, Update now goes back to the stable version.
- **Crash reports and bug reports:** sent through the relays, without your IP address.

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl + Alt + R | Options window |
| Ctrl + Alt + B | Send the console log to the developers |
| Ctrl + Q | Close Firefox and go back to the launch page |

### Options

| Option | Effect |
| --- | --- |
| Improve Gaming Performance | WebGL for websites, and GPU drawing when the GPU is faster than drawing in software. |
| Resolution | How many pixels Firefox is drawn with. Above Current, GPU acceleration turns on. |
| GPU acceleration | Draws with the GPU through WebGL2. On by itself when the GPU test finds a fast GPU. |
| UDP relays only | The relay race uses only relays that also carry UDP. |
| Nearby relay servers | Uses the nearby relay (website copies only). On by default. |
| JavaScript JIT | Compiles websites' JavaScript to WebAssembly. On by default. |
| Reduce motion (less CPU) | Websites skip decorative animations. On by default. |
| Block Firefox's background calls to Mozilla | No telemetry, experiments, recommendations or background downloads. On by default. |
| Remember sites' scripts | Keeps compiled scripts with the disk cache. On by default. |
| Smoother scrolling without a GPU (draw once) | Shows the CPU-drawn picture as it is. Off by default. |
| Save websites' files between visits | Firefox's disk cache, in the site's browser storage (website copies, multi-threaded). |
| Keep the engine ready on this device | Keeps the unpacked engine (about 330 MB) in the site's storage for faster launches. Firefox then reads its front-end files from there as it needs them, instead of from memory. |
| Send crash reports | Sends the error details when Firefox stops with an error. |
| Block ads with uBlock Origin | An Install button downloads uBlock Origin (4 MB, through the relay); the switch turns it on and off; Uninstall removes it. |
| WISP server | A relay to try first. Shows the relay in use. |
| Reopen your tabs | Tabs from last time come back at launch. On by default. |
| Open after launch | A page to open when Firefox starts. |

Apply restarts Firefox with the changed options and keeps the window open. Close keeps the changes
for the next start.

## Host it

Upload `proxyfox.html` with the `icons/` folder next to it. For the installable app, also upload
`sw.js` and `manifest.webmanifest`, and for Check for updates, `version.json`.

Multi-threading needs cross-origin isolation:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

If your host can't send these headers, `sw.js` adds them to every response it serves, so from the
second visit on the page is multi-threaded. Without either, it runs single-threaded.

## Build the loader

The loader (`loader.html`, `loader.svg`) is a small page that downloads the signed `proxyfox.html`
through a relay, checks its signature and keeps it on the device. `proxyfox.html` itself is built in
a separate repository and published here.

```bash
npm install
npm run build
```

### Files

| File | What it is |
| --- | --- |
| `proxyfox.html`, `proxyfox.html.sig` | The browser in one file, and its signature. |
| `version.json` | The newest build and its updates, for Check for updates. |
| `loader.html`, `loader.svg`, `loader-sw.js` | The loader, and its service worker (installable, opens offline). |
| `kit.html`, `kit/` | The loader kit: a zip of the loader files, `loader-sw.js` and header settings (`_headers`, `vercel.json`), so a loader hosted anywhere is multi-threaded. |
| `svg/` | The loader's source (`loader.js`, `tls.js`) and its build (`make-svg.mjs`). |
| `sw.js`, `manifest.webmanifest`, `icons/` | The installable app for `proxyfox.html` opened directly. |
| `proxyfox.swbn`, `update.json`, `iwa/` | The Isolated Web App build, its update manifest and its source. |
| `ublock/` | uBlock Origin, downloaded on demand from the Options window. |
| `index.html`, `study/`, `privacy.html`, `terms.html` | The site's pages. |

## Privacy and security

> [!WARNING]
> Read this before using Proxyfox.

- **Relays are third parties.** Every connection you make goes through a relay, which can see where
  it goes. HTTPS sites stay encrypted end to end.
- **Follow your network's rules.**

## License

The code written for this project is under the Proxyfox license ([LICENSE](LICENSE)): it may be used,
shared and changed, without publishing source, as long as copies and changed versions keep "Made by
CodedbyZach, zaka13alt and cdrlol", the Discord button and the Proxyfox name on their launch page.
Those conditions apply to the project's own code only.

Gecko, Firefox and firefox-wasm, and this project's changes to them, are under the Mozilla Public
License 2.0 only. Their source is the **Download (zip)** in the Licenses section of `proxyfox.html`,
with the upstream commits the engine was built from.

Other bundled parts keep their own licenses: zstddec (MIT), Lucide icons (ISC), uBlock Origin
(GPL-3.0), the root certificates (MPL-2.0), and the fonts (SIL Open Font License 1.1; DejaVu Sans:
Bitstream Vera and Arev licenses; Droid Sans Fallback: Apache License 2.0). Full texts are in the
Licenses section of `proxyfox.html`. Firefox is a trademark of the Mozilla Foundation; this is an
unofficial build.
