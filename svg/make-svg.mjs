#!/usr/bin/env node
// Builds loader.svg and loader.html from svg/loader.js and svg/tls.js: bundles them and puts them in the
// SVG's script. Run after changing loader.js or tls.js:
//
//   npm install
//   npm run build
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'loader.svg'); // proxyfox.svg is a redirect to loader.html (old links)
// No tab icon (update 74): nothing in the loader says what it is while it loads. Once Proxyfox runs
// in its frame, it puts its own icon and name on this page (app.js brandLoaderTab).

// The relays, built into the loader as invisible characters (hidden-list.js; update 73), so the loader
// carries them but no file here shows them. wisps.json is only present while the private
// repository's wisps-sync workflow builds the loader (it isn't kept in this repository). Any other
// build (build-loader.yml after a change to the loader's code) reuses the hidden list of the loader
// built before.
import { hideText, revealText } from './hidden-list.js';
const HIDDEN_RUN = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]{64,}/u;
const isRelay = (u) => typeof u === 'string' && /^wss?:\/\/[^\s"]+$/.test(u);
const listFile = path.join(HERE, '..', 'wisps.json');
let hidden;
if (fs.existsSync(listFile)) {
  let list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
  if (list && !Array.isArray(list) && typeof list === 'object') list = Object.values(list).flat();
  if (!Array.isArray(list) || !list.length || !list.every(isRelay)) throw new Error('wisps.json must list wss:// relay addresses');
  hidden = hideText(JSON.stringify([...new Set(list)]));
} else {
  hidden = fs.readFileSync(path.join(HERE, '..', 'loader.svg'), 'utf8').match(HIDDEN_RUN)?.[0];
  if (!hidden) throw new Error('no wisps.json, and loader.svg has no hidden relay list to reuse');
}
const relayCount = JSON.parse(revealText(hidden)).length;
const bundle = await build({
  entryPoints: [path.join(HERE, 'loader.js')],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  legalComments: 'inline',
  write: false,
  logLevel: 'warning',
  define: { __WISPS__: JSON.stringify(hidden) },
  charset: 'utf8', // the invisible characters stay as they are (not \u escapes)
});
// The name where a web filter can read it (update 95): the tab title, and "Proxyfox" as a word in
// the script's text, spelled with a Cyrillic "о" (U+043E) in place of the Latin "o". It looks the
// same, but a filter searching for "proxy" doesn't find it. Identifiers, header names and storage
// keys stay as they are (only the whole word, not part of a longer name). proxyfox.html does the
// same for its own page (resources/pack.mjs in the private repository).
const TITLE = 'Prоxyfox';
// What Proxyfox may use in the loader's frame. On a website the frame is of the same site and may use all of it anyway; in
// a loader opened from disk it isn't, and what this doesn't name is refused: the camera and the microphone, sharing the
// screen, game controllers, and keeping the screen on.
const ALLOW = 'cross-origin-isolated; clipboard-read; clipboard-write; fullscreen; geolocation; autoplay; publickey-credentials-create; publickey-credentials-get; camera; microphone; display-capture; gamepad; screen-wake-lock';
const loaderJs = bundle.outputFiles[0].text.replace(/(?<![\w$-])Proxyfox(?![\w$])/g, TITLE);
// Inside CDATA only "]]>" can end the script early: split it across two CDATA sections.
const js = loaderJs.replace(/]]>/g, ']]]]><![CDATA[>');

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Proxyfox: Made by CodedbyZach, zaka13alt and cdrlol. A loader that downloads proxyfox.html
     through a WISP relay and runs it. Licensed under the GNU AGPL 3.0 with an attribution term
     (LICENSE in https://github.com/The-Unblocked-Initiative-Repo-Access/proxyfox-html-public).
     It runs only a proxyfox.html signed by Proxyfox (proxyfox.html.sig).
     Built from svg/loader.js by svg/make-svg.mjs. -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xhtml="http://www.w3.org/1999/xhtml"
     width="100%" height="100%" style="display:block;margin:0;padding:0;background:#131211;">
  <title>${TITLE}</title>
  <foreignObject x="0" y="0" width="100%" height="100%">
    <xhtml:iframe id="pf-frame"
      allow="${ALLOW}"
      style="position:absolute;inset:0;width:100%;height:100%;border:0;margin:0;padding:0;display:block;background:#131211;"></xhtml:iframe>
    <xhtml:div id="pf-progress" style="position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:#131211;color:#ecebe8;font:600 14px/1 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-variant-numeric:tabular-nums;">
      <xhtml:div style="width:min(260px,70vw);height:4px;border-radius:2px;background:#2c2b29;overflow:hidden;"><xhtml:div id="pf-bar" style="height:100%;width:0;background:#7bd648;transition:width .2s;"></xhtml:div></xhtml:div>
    </xhtml:div>
  </foreignObject>
  <script><![CDATA[
${js}
  ]]></script>
</svg>
`;
fs.writeFileSync(OUT, svg);
console.log(`make-svg: wrote ${OUT} (${(svg.length / 1048576).toFixed(2)} MB)`);

// The same loader as an HTML page (loader.html), for hosts that take HTML but not SVG.
// In HTML a script can't contain "</script", so that is escaped instead of "]]>".
const htmlJs = loaderJs.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const html = `<!doctype html>
<!-- Proxyfox: Made by CodedbyZach, zaka13alt and cdrlol. A loader that downloads proxyfox.html
     through a WISP relay and runs it. Licensed under the GNU AGPL 3.0 with an attribution term
     (LICENSE in https://github.com/The-Unblocked-Initiative-Repo-Access/proxyfox-html-public).
     It runs only a proxyfox.html signed by Proxyfox (proxyfox.html.sig).
     Built from svg/loader.js by svg/make-svg.mjs. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${TITLE}</title>
<link rel="manifest" href="manifest.webmanifest">
<meta name="theme-color" content="#131211">
<style>html, body { margin: 0; height: 100%; background: #131211; overflow: hidden; }</style>
</head>
<body>
<iframe id="pf-frame"
  allow="${ALLOW}"
  style="position:fixed;inset:0;width:100%;height:100%;border:0;margin:0;padding:0;display:block;background:#131211;"></iframe>
<div id="pf-progress" style="position:fixed;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;background:#131211;">
  <div style="width:min(260px,70vw);height:4px;border-radius:2px;background:#2c2b29;overflow:hidden;"><div id="pf-bar" style="height:100%;width:0;background:#7bd648;transition:width .2s;"></div></div>
</div>
<script>
${htmlJs}
</script>
</body>
</html>
`;
const HTML_OUT = path.join(HERE, '..', 'loader.html');
fs.writeFileSync(HTML_OUT, html);
console.log(`make-svg: wrote ${HTML_OUT} (${(html.length / 1024).toFixed(1)} KB)`);
