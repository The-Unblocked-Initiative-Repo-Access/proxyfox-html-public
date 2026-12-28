#!/usr/bin/env node
// Builds Proxyfox as an Isolated Web App: a signed web bundle (proxyfox.swbn) made from proxyfox.html.
//
//   PROXYFOX_IWA_KEY="$(cat iwa-key.pem)" node iwa/build.mjs [proxyfox.html] [--dir out/]
//
// Ported from IkerAlvaro's fork, with this project's own signing key (the PROXYFOX_IWA_KEY secret,
// .github/workflows/iwa.yml builds it after every new proxyfox.html).
//   node iwa/build.mjs --new-key        prints a new Ed25519 key (keep it: it IS the app's identity)
//
// What an IWA changes, and what this does about it:
// - Its CSP is fixed: script-src 'self' 'wasm-unsafe-eval', Trusted Types required. proxyfox.html
//   runs everything from inline scripts and blob:/data: URLs, so here each piece becomes a file of
//   the bundle: app.js (the page's module), engine/gecko-glue.js (gecko.js with the page's own
//   GLUE_PATCHES applied now instead of at start), and the engine's clock worker, audio worklets
//   and thread probe. boot.js gives Trusted Types a pass-through default policy.
// - The embedded assets are files of the bundle (assets/NAME, the stored zstd bytes) instead of
//   Base64 in the page: 21 MB less, and nothing to parse or decode from text at each start.
// - It is always cross-origin isolated: threads, SharedArrayBuffer and a saved profile, with no
//   service worker or special headers.
// - It may use Direct Sockets: boot.js answers the app's WISP connection itself and opens each
//   stream as a real TCP/UDP socket (no relay).
// Every change is checked to apply exactly once: a proxyfox.html this doesn't fit stops the build.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import * as wbn from 'wbn';
import * as wbnSign from 'wbn-sign';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const args = process.argv.slice(2);

if (args.includes('--new-key')) {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  process.stdout.write(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  process.exit(0);
}
const dirAt = args.indexOf('--dir');
const DIR = dirAt >= 0 ? args[dirAt + 1] : null; // also write the files, unpacked (for testing)
const IN = args.find((a, i) => !a.startsWith('--') && i !== dirAt + 1) || path.join(ROOT, 'proxyfox.html');
const OUT = path.join(ROOT, 'proxyfox.swbn');
// Where the bundle is published (this repository, served at pr0xyfox.dev): installed copies look for updates in
// update.json there (the manifest's update_manifest_url).
const SITE = 'https://pr0xyfox.dev/';

const fail = (m) => { throw new Error(`iwa: ${m}`); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
// Replaces `from` with `to`, which must be there exactly once.
const once = (src, from, to, what) => {
  const n = src.split(from).length - 1;
  if (n !== 1) fail(`${what}: found ${n} times, expected once (proxyfox.html changed: update iwa/build.mjs)`);
  return src.replace(from, () => to);
};
const zstdDecode = (bytes) => {
  if (typeof zlib.zstdDecompressSync === "function") return zlib.zstdDecompressSync(bytes, { params: { [zlib.constants.ZSTD_d_windowLogMax]: 31 } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iwa-'));
  try {
    fs.writeFileSync(path.join(dir, 'in'), bytes);
    execFileSync('zstd', ['-q', '-d', '-f', '--long=31', path.join(dir, 'in'), '-o', path.join(dir, 'out')]);
    return fs.readFileSync(path.join(dir, 'out'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

// ------------------------------------------------------------------ take proxyfox.html apart --
const html = fs.readFileSync(IN, 'utf8');
const MANIFEST_RE = /<script type="application\/json" id="asset-manifest">([^<]*)<\/script>/;
const mm = MANIFEST_RE.exec(html) || fail('no asset manifest');
const manifest = JSON.parse(mm[1]);
const assets = new Map();
// The asset blocks: Base64, or ascii7 since update 70 (7 bits per character; NUL, CR, "<" and "~"
// written as "~a".."~d"; exactly `stored` bytes, the last group's padding dropped).
const ASCII7_SPECIAL = [0, 13, 60, 126];
function ascii7Decode(text, size) {
  const src = Buffer.from(text, 'latin1');
  const out = Buffer.alloc(size + 7);
  const g = new Uint8Array(8);
  let o = 0, k = 0;
  while (k < src.length && o < size) {
    let j = 0;
    for (; j < 8 && k < src.length; j++) {
      let c = src[k++];
      if (c === 126) c = ASCII7_SPECIAL[src[k++] - 97];
      g[j] = c;
    }
    for (let q = j; q < 8; q++) g[q] = 0;
    out[o] = (g[0] << 1) | (g[1] >> 6);
    out[o + 1] = (g[1] << 2) | (g[2] >> 5);
    out[o + 2] = (g[2] << 3) | (g[3] >> 4);
    out[o + 3] = (g[3] << 4) | (g[4] >> 3);
    out[o + 4] = (g[4] << 5) | (g[5] >> 2);
    out[o + 5] = (g[5] << 6) | (g[6] >> 1);
    out[o + 6] = (g[6] << 7) | g[7];
    o += 7;
  }
  if (o < size) fail(`ascii7: decoded ${o} bytes, expected ${size}`);
  return out.subarray(0, size);
}
// Since update 150 also ascii7x (proxyfox's resources/src/ascii7.js): pieces of 144 7-bit groups
// (126 bytes), each opened by a key byte. A key below 126 is XORed into every group of the piece
// (chosen so no group becomes NUL, CR or "<"); the key "~" means the piece is written as ascii7.
const ASCII7X_PIECE = 126;
function ascii7xDecode(text, size) {
  const src = Buffer.alloc(text.length + 8);
  src.write(text, 'latin1');
  const n = text.length;
  const out = Buffer.alloc(size + 7);
  const g = new Uint8Array(152);
  let k = 0;
  for (let o = 0; o < size; o += ASCII7X_PIECE) {
    if (k >= n) fail(`ascii7x: decoded ${o} bytes, expected ${size}`);
    const key = src[k++];
    const c = Math.min(144, Math.ceil(((size - o) * 8) / 7));
    g.fill(0);
    if (key === 126) {
      for (let j = 0; j < c; j++) { let v = src[k++]; if (v === 126) v = ASCII7_SPECIAL[src[k++] - 97]; g[j] = v; }
    } else {
      for (let j = 0; j < c; j++) g[j] = src[k++] ^ key;
    }
    for (let j = 0, q = o; j < c; j += 8, q += 7) {
      out[q] = (g[j] << 1) | (g[j + 1] >> 6);
      out[q + 1] = (g[j + 1] << 2) | (g[j + 2] >> 5);
      out[q + 2] = (g[j + 2] << 3) | (g[j + 3] >> 4);
      out[q + 3] = (g[j + 3] << 4) | (g[j + 4] >> 3);
      out[q + 4] = (g[j + 4] << 5) | (g[j + 5] >> 2);
      out[q + 5] = (g[j + 5] << 6) | (g[j + 6] >> 1);
      out[q + 6] = (g[j + 6] << 7) | g[j + 7];
    }
  }
  if (k > n) fail('ascii7x: the text ends early');
  return out.subarray(0, size);
}
// Since update 136 a file's text can be in several blocks one after the other (the manifest's
// blocks says how many; the ones after the first have data-part="N"): joined in page order.
const texts = new Map();
for (const m of html.matchAll(/<script type="application\/octet-stream" data-asset="([^"]+)" data-encoding="(base64|ascii7x?)"(?: data-part="\d+")?>([^<]*)<\/script>/g)) {
  const t = texts.get(m[1]) || { enc: m[2], parts: [] };
  t.parts.push(m[3]);
  texts.set(m[1], t);
}
for (const [name, t] of texts) {
  const a = manifest.assets[name] || fail(`${name} isn't in the manifest`);
  if (t.parts.length !== (a.blocks || 1)) fail(`${name} has ${t.parts.length} of its ${a.blocks || 1} blocks`);
  const text = t.parts.join('');
  const bytes = t.enc === 'ascii7x' ? ascii7xDecode(text, a.stored) : t.enc === 'ascii7' ? ascii7Decode(text, a.stored) : Buffer.from(text, 'base64');
  if (bytes.length !== a.stored || sha(bytes) !== a.sha256) fail(`${name} doesn't match its manifest entry`);
  assets.set(name, bytes);
}
for (const name of Object.keys(manifest.assets)) if (!assets.has(name)) fail(`${name} is missing`);
const MODULE_OPEN = '<script type="module">';
const modAt = html.lastIndexOf(MODULE_OPEN);
const modEnd = html.lastIndexOf('</script>');
if (modAt < 0 || modEnd < modAt) fail('no module script');
let app = html.slice(modAt + MODULE_OPEN.length, modEnd);
if (html.slice(modEnd + 9).replace(/\s|<\/body>|<\/html>/g, '') !== '') fail('something follows the module script');

// ------------------------------------------------------------------ engine glue --
const gA = app.indexOf('var GLUE_PATCHES = ['), gB = app.indexOf('function patchGlue(src)');
if (gA < 0 || gB < gA) fail('no GLUE_PATCHES');
// The page's own patch list, as the page applies it (patchGlue), here at build time.
const GLUE_PATCHES = new Function(`${app.slice(gA, gB)}; return GLUE_PATCHES;`)();
const geckoMeta = manifest.assets['gecko.js'];
let glue = (geckoMeta.compression === 'zstd' ? zstdDecode(assets.get('gecko.js')) : assets.get('gecko.js')).toString('utf8');
// As the page's patchGlue: patches with a group are forms of one fix for different engine builds
// (with and without debug checks, update 150): one that doesn't fit is skipped, but one of each
// group must fit.
const groups = new Map();
for (const p of GLUE_PATCHES) {
  const n = glue.split(p.from).length - 1;
  if (p.group && n === 0) { if (!groups.has(p.group)) groups.set(p.group, 0); continue; }
  if (n !== (p.count ?? 1)) fail(`glue patch "${p.name}" fits ${n} times`);
  if (p.group) groups.set(p.group, (groups.get(p.group) || 0) + 1);
  glue = glue.split(p.from).join(p.to);
}
for (const [g, fitted] of groups) if (!fitted) fail(`glue patch group "${g}": none of its forms fits`);
const files = new Map(); // path -> [bytes, content type]
const js = (p, src) => files.set(p, [Buffer.from(src, 'utf8'), 'text/javascript; charset=utf-8']);

// The clock worker: its code was a string made into a blob: URL.
{
  const re = /new Worker\(URL\.createObjectURL\(new Blob\(\[("(?:[^"\\]|\\.)*")\], \{ type: "text\/javascript" \}\)\)\)/g;
  const found = [...glue.matchAll(re)];
  if (found.length !== 1) fail(`clock worker found ${found.length} times`);
  js('/engine/clock-worker.js', JSON.parse(found[0][1]) + '\n');
  glue = once(glue, found[0][0], 'new Worker("/engine/clock-worker.js")', 'clock worker');
}
// The audio sink worklet: its code was a string made into a data: URL.
{
  const URL_LINE = 'var url = "data:application/javascript;charset=utf-8," + encodeURIComponent(code);';
  const at = glue.indexOf(URL_LINE);
  const codeAt = glue.lastIndexOf('var code = ', at);
  if (at < 0 || codeAt < 0) fail('audio sink worklet not found');
  const expr = glue.slice(codeAt + 'var code = '.length, at).trim().replace(/;$/, '');
  js('/engine/host-audio-sink.js', new Function(`return (${expr});`)() + '\n');
  glue = once(glue, URL_LINE, 'var url = "/engine/host-audio-sink.js";', 'audio sink worklet');
}
// The audio mix worklet: a function of the glue, made into a blob: URL with toString().
{
  const DECL = 'var geckoAudioOutWorklet = ';
  const at = glue.indexOf(DECL);
  if (at < 0 || glue.indexOf(DECL, at + 1) >= 0) fail('geckoAudioOutWorklet not found once');
  // The function expression, exactly (acorn finds where it ends).
  const fn = acorn.parseExpressionAt(glue, at + DECL.length, { ecmaVersion: 'latest' });
  if (fn.type !== 'FunctionExpression') fail('geckoAudioOutWorklet is not a function');
  js('/engine/gecko-out-mix.js', `(${glue.slice(fn.start, fn.end)})();\n`);
  glue = once(glue, 'return URL.createObjectURL(new Blob([ "(" + geckoAudioOutWorklet.toString() + ")();" ], {\n      type: "text/javascript"\n    }));',
    'return "/engine/gecko-out-mix.js";', 'audio mix worklet');
}
for (const bad of [/\beval\(/, /new Function\b/, /data:application\/javascript/]) if (bad.test(glue)) fail(`the glue still has ${bad}`);
// The engine's threads run this file too: they need the same Trusted Types policy.
js('/engine/gecko-glue.js', `if (self.trustedTypes && !self.trustedTypes.defaultPolicy) self.trustedTypes.createPolicy("default", { createHTML: (s) => s, createScriptURL: (s) => s, createScript: (s) => s });\n${glue}`);

// ------------------------------------------------------------------ the page's module --
// The engine: its patched glue is a file now, not a blob: URL made at start.
app = once(app, 'var geckoBlobUrl = () => _geckoUrl ??= toBlobUrl(geckoGlueSource);', 'var geckoBlobUrl = () => "/engine/gecko-glue.js";', 'engine script');
// wasm-bindgen (epoxy, in builds before update 77) asks for Function("return this") to find the
// global object. Update 77 and later have their own HTTPS client and no epoxy.
if (app.includes('const ret = new Function(getStringFromWasm0(arg0, arg1));')) app = once(app, 'const ret = new Function(getStringFromWasm0(arg0, arg1));',
  'const src = getStringFromWasm0(arg0, arg1);\n    const ret = /^\\s*return this;?\\s*$/.test(src) ? function() { return globalThis; } : new Function(src);', 'Function("return this")');
// The thread check's tiny worker.
const PROBE = 'onmessage=e=>{Atomics.store(new Int32Array(e.data.buffer),0,7);postMessage(1)}';
app = once(app, `url = URL.createObjectURL(new Blob(["${PROBE}"], { type: "text/javascript" }));`, 'url = "/engine/probe-worker.js";', 'thread check worker');
js('/engine/probe-worker.js', PROBE + '\n');
// Engine files kept on the device (OPFS): an IWA keeps them like a website does.
app = once(app, 'function siteStorage() {\n  return ', 'function siteStorage() {\n  return location.protocol === "isolated-app:" || ', 'site storage');
// The assets: files of the bundle, read as they are stored (no Base64).
app = once(app, 'async function decodeAssets() {', 'var iwaAsset = async (name) => new Uint8Array(await (await fetch("/assets/" + name)).arrayBuffer());\nasync function decodeAssets() {', 'asset reader');
// The first of `edits` ([from, to]) that the module has (its code changed over the updates).
const onceOf = (src, edits, what) => {
  const e = edits.find(([from]) => src.includes(from));
  if (!e) fail(`${what}: none of its ${edits.length} forms found (proxyfox.html changed: update iwa/build.mjs)`);
  return once(src, e[0], e[1], what);
};
app = onceOf(app, [
  ['const bytes2 = await blockBytes(takeBase64(name), meta);', 'const bytes2 = await iwaAsset(name);'], // update 70+
  ['const bytes = await base64ToBytes(takeBase64(name));', 'const bytes = await iwaAsset(name);'],
], 'asset decoding');
app = onceOf(app, [
  ['const block2 = document.querySelector(\'script[data-asset="mpl-source.zip"]\');\n  if (!block2?.firstChild) return;\n  const bytes2 = await blockBytes(block2.textContent, manifest.assets["mpl-source.zip"]);',
    'const bytes2 = await iwaAsset("mpl-source.zip");'], // update 70+
  ['const block2 = document.querySelector(\'script[data-asset="mpl-source.zip"]\');\n  if (!block2?.firstChild) return;\n  const bytes = await base64ToBytes(block2.textContent);',
    'const bytes = await iwaAsset("mpl-source.zip");'],
], 'MPL source download');
// The worker behind video calls and game streams was made from a blob: URL, which the app's CSP
// doesn't run (script-src 'self'), so neither ever connected here. It is a file of the bundle now.
if (assets.has('webrtc-worker.js')) {
  const packed = assets.get('webrtc-worker.js');
  js('/engine/webrtc-worker.js', manifest.assets['webrtc-worker.js'].compression === 'zstd' ? zstdDecode(packed) : packed);
  app = once(app, 'const code = await pageData("webrtc-worker.js");\n    rtc = new WispRTC(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));',
    'rtc = new WispRTC("/engine/webrtc-worker.js");', 'calls and game streams worker');
}
js('/app.js', app);
js('/boot.js', fs.readFileSync(path.join(HERE, 'boot.js'), 'utf8'));
for (const [name, bytes] of assets) files.set(`/assets/${name}`, [bytes, 'application/octet-stream']);

// ------------------------------------------------------------------ the page --
let page = html.slice(0, mm.index + mm[0].length);
// Since update 112 a classic script just before the asset manifest starts unpacking while the page
// loads (early-unpack.js). Here the assets are files of the bundle, so it is left out; app.js works
// without it (globalThis.__pfEarly is optional).
page = page.replace(/<script>(?:(?!<\/script>)[\s\S])*<\/script>\s*(?=<script type="application\/json" id="asset-manifest">)/, '');
// Since update 149 the head's first script is the pause screen's (it stops the page when it was
// paused, pf-paused). Here it is a file, loaded right after boot.js: it sets innerHTML, which the
// IWA's Trusted Types allow only once boot.js has made its default policy.
let pauseTag = '';
const pauseScript = /<script>((?:(?!<\/script>)[\s\S])*?pf-paused(?:(?!<\/script>)[\s\S])*)<\/script>\s*/.exec(page);
if (pauseScript) {
  js('/pause.js', pauseScript[1]);
  page = page.replace(pauseScript[0], () => '');
  pauseTag = '\n<script src="/pause.js"></script>';
}
page = once(page, '</title>', `</title>\n<link rel="manifest" href="/.well-known/manifest.webmanifest">\n<script src="/boot.js"></script>${pauseTag}`, 'title');
page += '\n<script type="module" src="/app.js"></script>\n</body>\n</html>\n';
if (/<script(?![^>]*\bsrc=)(?![^>]*type="application\/json")[^>]*>/.test(page)) fail('the page still has an inline script');
const htmlFile = [Buffer.from(page, 'utf8'), 'text/html; charset=utf-8'];
files.set('/', htmlFile);
files.set('/index.html', htmlFile);

// ------------------------------------------------------------------ icons and the app's manifest --
const ico = fs.readFileSync(path.join(ROOT, 'favicon.ico'));
files.set('/icons/favicon.ico', [ico, 'image/x-icon']);
const icons = [];
for (let i = 0, n = ico.readUInt16LE(4); i < n; i++) {
  const e = 6 + 16 * i, size = ico[e] || 256, len = ico.readUInt32LE(e + 8), off = ico.readUInt32LE(e + 12);
  const png = ico.subarray(off, off + len);
  if (png.subarray(0, 4).toString('latin1') !== '\x89PNG') continue;
  files.set(`/icons/icon-${size}.png`, [png, 'image/png']);
  icons.push({ src: `/icons/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' });
}
if (!icons.length) fail('favicon.ico has no PNG image for the app icon');
const b = manifest.build || {};
// The last number is the bundle's own revision for the same proxyfox.html build. Patch 78: one more
// than the last build's (update.json). It had to be raised by hand when iwa/ changed without a new
// proxyfox.html, and wasn't, so installed copies never took what had changed.
const release = `${b.update?.id ?? 0}.${(b.date || '1970-01-01').replace(/-/g, '')}.`;
let last = '';
try { last = JSON.parse(fs.readFileSync(path.join(ROOT, 'update.json'), 'utf8')).versions[0].version; } catch {}
const version = release + (last.startsWith(release) ? Number(last.slice(release.length)) + 1 : 0);
// The app's name as people see it (update 95): "Proxyfox" spelled with a Cyrillic "о" (U+043E)
// in place of the Latin "o", like the page's title, so a filter searching for "proxy" doesn't find it.
const appName = (b.brandName || 'Proxyfox').replace(/(pr)(o)(xyfox)/gi, (m, a, o, c) => a + (o === 'O' ? 'О' : 'о') + c);
const webManifest = {
  name: appName,
  short_name: appName,
  description: `Firefox ${b.geckoVersion || ''} (Gecko compiled to WebAssembly), as an installed app that connects on its own`.replace(/\s+/g, ' '),
  id: '/',
  start_url: '/',
  scope: '/',
  version,
  update_manifest_url: `${SITE}update.json`,
  display: 'standalone',
  display_override: ['standalone'],
  // One window: a second launch focuses the open one instead of loading another 600 MB engine.
  launch_handler: { client_mode: 'focus-existing' },
  background_color: '#131211',
  theme_color: '#131211',
  icons,
  categories: ['productivity', 'utilities'],
  // What the app may use. cross-origin-isolated: threads and SharedArrayBuffer. direct-sockets: its
  // own TCP/UDP connections (boot.js). The rest: what Firefox in the page needs (copy and paste,
  // full screen, sound, location for sites that ask, passkeys).
  permissions_policy: {
    'cross-origin-isolated': ['self'],
    'direct-sockets': ['self'],
    'clipboard-read': ['self'],
    'clipboard-write': ['self'],
    fullscreen: ['self'],
    autoplay: ['self'],
    geolocation: ['self'],
    camera: ['self'], // these three were missing, and what isn't listed is off in an installed app (patch 29)
    microphone: ['self'],
    gamepad: ['self'],
    'display-capture': ['self'], // sharing your screen in a call: patch 137 brought it to the page, and here the app refused it
    'publickey-credentials-get': ['self'],
    'publickey-credentials-create': ['self'],
    'keyboard-lock': ['self'], // Ctrl+T, Ctrl+W, Ctrl+Tab ... go to Firefox, not to the browser hosting the app
    'screen-wake-lock': ['self'], // the screen stays on while Proxyfox is in use (video, reading)
    'window-management': ['self'], // full screen on the display the person chooses
  },
};
const wm = [Buffer.from(JSON.stringify(webManifest, null, 2)), 'application/manifest+json'];
files.set('/.well-known/manifest.webmanifest', wm);
files.set('/manifest.webmanifest', wm);

// ------------------------------------------------------------------ write --
if (DIR) {
  for (const [p, [bytes]] of files) {
    const f = path.join(DIR, p === '/' ? 'index.html' : p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, bytes);
  }
  console.log(`iwa: files in ${DIR}`);
}
const pem = process.env.PROXYFOX_IWA_KEY;
if (!pem) {
  console.log('iwa: no PROXYFOX_IWA_KEY: not bundled (node iwa/build.mjs --new-key makes one)');
  process.exit(0);
}
const builder = new wbn.BundleBuilder('b2');
for (const [p, [bytes, type]] of [...files].sort(([a], [b2]) => (a < b2 ? -1 : 1))) {
  builder.addExchange(p, 200, { 'Content-Type': type }, bytes);
}
const bundle = builder.createBundle();
const signed = await wbnSign.SignedWebBundle.fromWebBundle(bundle, [new wbnSign.NodeCryptoSigningStrategy(wbnSign.parsePemKey(pem))]);
const bytes = signed.getSignedWebBundleBytes();
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, bytes);
const id = signed.getWebBundleId();
fs.writeFileSync(path.join(ROOT, 'update.json'), JSON.stringify({ versions: [{ version, src: `${SITE}proxyfox.swbn` }] }, null, 2) + '\n');
console.log(`iwa: ${OUT} (${(bytes.length / 1048576).toFixed(1)} MB, version ${version})`);
console.log(`iwa: app id ${id}: isolated-app://${id}/`);
