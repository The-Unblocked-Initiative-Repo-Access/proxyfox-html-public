// proxyfox.svg's script (svg/make-svg.mjs builds it into the SVG): a standalone loader.
//
// Put proxyfox.svg on any site (or open it from disk) and it downloads the newest proxyfox.html
// from this repository through a WISP relay, and runs it in a frame that fills the window.
//
// The connection is TLS done with the browser's own crypto (tls.js, based on zaka13alt's loader),
// which doesn't check GitHub's certificate. What makes it safe is the signature instead: each
// proxyfox.html has a proxyfox.html.sig (made by svg/sign.mjs with a private key only the sign
// workflow has), and the loader runs a file only if its SHA-256 and size match a signature that
// checks out with PUBLIC_KEY. A relay that answers in GitHub's place can't make one.
//
// Where the site allows it (Cache Storage), the file is kept: later opens start it at once and
// look for a newer signed file in the background, which the next open uses. Multi-threading and a
// saved profile need the page showing this SVG to be cross-origin isolated; the frame inherits it.
import { httpsGet } from './tls.js';
import { revealText } from './hidden-list.js';

const BASE = 'https://raw.githubusercontent.com/The-Unblocked-Initiative-Repo-Access/proxyfox-html-public/main/';
// The relays: one list (["wss://...", ...]; an older list per web filter is joined into one). All of
// them are raced (fastestRelay) and the first to answer as a WISP relay gets the downloads; if it
// fails, the race runs again without it. Built in by svg/make-svg.mjs as invisible characters
// (hidden-list.js): since update 73 the list isn't in this repository, only inside the built loader.
// A list an older loader kept on this device (localStorage) is still used, before the built-in one.
const BUILT_IN = JSON.parse(revealText(__WISPS__)); // invisible characters in the file (hidden-list.js)
const WISPS_KEY = 'proxyfox-svg-wisps';
const isRelay = (u) => typeof u === 'string' && /^wss?:\/\/[^\s"]+$/.test(u);
function parseRelays(data) {
  if (data && !Array.isArray(data) && typeof data === 'object') data = Object.values(data).flat();
  if (!Array.isArray(data)) return null;
  const urls = [...new Set(data.filter(isRelay))];
  return urls.length ? urls : null;
}
function relays() {
  let kept = null;
  try { kept = parseRelays(JSON.parse(localStorage.getItem(WISPS_KEY) || 'null')); } catch {}
  return [...new Set([...(kept || []), ...BUILT_IN])];
}
// svg/sign.mjs --new-key prints this (and the private key, for the PROXYFOX_SIGNING_KEY secret).
const PUBLIC_KEY = { kty: 'EC', crv: 'P-256', x: 'g6ninswrJTM9o-G1PSQXPRAXvrOILC7-fVOIVR8plng', y: 'x9iac4XTqmRNVRoynlrAeW1nkSoyyL4ijBX5LL0Xiz8' };
const CACHE = 'proxyfox-svg';
const TEST = globalThis.__proxyfoxSvgTest || null; // local tests only: { base, relays, noDirect }
// Beta updates (Proxyfox's launch page, update 92: the same storage key): the beta branch, which has
// every update as soon as it's built (signed like main). If it can't be had, main for this load.
const BETA_BASE = BASE.replace(/main\/$/, 'beta/');
const BETA_KEY = 'proxyfox-beta';
let betaFailed = false;
const beta = () => { if (betaFailed || TEST) return false; try { return localStorage.getItem(BETA_KEY) === '1'; } catch { return false; } };
const base = () => TEST?.base || (beta() ? BETA_BASE : BASE);
const KEY = () => `${base()}proxyfox.html`; // the kept copy's key in Cache Storage (one per branch)
const OTHER_KEY = () => `${base() === BETA_BASE ? BASE : BETA_BASE}proxyfox.html`;
// The kept copy of this branch, else the other branch's (after a switch: shown until the new one is
// here, and the new one is downloaded as an update of it, only the parts that changed).
const keptCopy = async (cache) => (cache ? (await cache.match(KEY()).catch(() => null)) || (TEST ? null : await cache.match(OTHER_KEY()).catch(() => null)) : null);

const $ = (id) => document.getElementById(id);
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

// A file of this repository: through the relays, then straight from the browser.
// Relays that failed in this page load: skipped for the files after, so each dead one costs once,
// not once per file. The relay that last worked goes first.
const failed = new Set();
let preferred = null;
// The relays race to connect: all of them start at once, and the first to finish its TLS handshake
// gets the request (purely the fastest); the others are closed and kept for a retry.
function race(queue, name, progress, range) {
  return new Promise((resolve) => {
    const live = new Map(); // relay -> AbortController
    let winner = null, last = null, done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const start = (relay) => {
      const ctrl = new AbortController();
      live.set(relay, ctrl);
      httpsGet(relay, base() + name, (n, t) => progress?.(n, t), {
        signal: ctrl.signal,
        range,
        onConnect: () => {
          if (winner) { if (winner !== relay) ctrl.abort(); return; } // a redirect connects the winner again
          winner = relay;
          for (const [r, c] of live) if (r !== relay) { c.abort(); queue.unshift(r); } // not their fault: kept for a retry
        },
      }).then((r) => {
        live.delete(relay);
        if (r.status !== (range ? 206 : 200)) throw new Error(`GitHub answered ${r.status}`);
        if (range && !String(r.headers?.['content-range'] || '').startsWith(`bytes ${range[0]}-${range[1]}/`)) throw new Error('GitHub answered another range');
        preferred = relay;
        finish({ body: r.body });
      }).catch((e) => {
        live.delete(relay);
        if (ctrl.signal.aborted && winner !== relay) return; // lost the race
        last = e;
        // GitHub's own answer isn't the relay's fault, except "too many requests" and the like: GitHub
        // counts per address, and a relay's is shared by everyone on it. The others weren't tried then, so where
        // only relays reach GitHub nothing was downloaded.
        if (!/GitHub answered (?!403|429|5\d\d)/.test(String(e?.message))) failed.add(relay);
        console.warn(`[proxyfox.svg] ${name} not through ${relay}: ${e?.message || e}`);
        if (winner === relay) finish({ retry: true, last }); // failed after it connected: race the rest again
        else if (!winner && !live.size) finish({ last }); // none of them connected
      });
    };
    const all = queue.splice(0);
    if (!all.length) return finish({ last });
    for (const relay of all) start(relay);
  });
}
// The WISP race, before a download: each relay only up to its first message. The first whose
// first message is a WISP packet for stream 0 (CONTINUE, or INFO from a WISP 2 relay) is the
// fastest; an address that accepts a WebSocket but isn't a WISP relay counts as failed. RACE_AT_ONCE
// at a time: in Chrome, past about 20 waiting WebSockets the others are held back by up to 5 s, and
// more than about 20 failed ones at once hold back every new WebSocket of the page (the downloads
// too) by 2 to 3 s for a while. The ones that answered before go first, fastest first (RELAY_STATS:
// what each relay did when last tried), then the ones not tried yet, then the ones that didn't
// answer. After the downloads, every
// relay not tried for a day is tried in the background, two a second (checkAllRelays).
const RACE_AT_ONCE = 20;
const RACE_TIMEOUT = 3000;
const RELAY_STATS = 'proxyfox-svg-relay-stats';
// Retried in the background after a day if it answered, a week if it didn't (each dead one is a red
// "WebSocket connection failed" line in the console, which the browser writes itself).
const RELAY_RETEST = 24 * 3600 * 1000;
const RELAY_RETEST_DEAD = 7 * 24 * 3600 * 1000;
function relayStats() {
  try { return JSON.parse(localStorage.getItem(RELAY_STATS) || '{}') || {}; } catch { return {}; }
}
function saveRelayStats(results) {
  try { localStorage.setItem(RELAY_STATS, JSON.stringify(Object.assign(relayStats(), results))); } catch {}
}
function raceOrder(list) {
  const stats = relayStats();
  const rank = (u) => { const s = stats[u]; return !s ? [1, 0] : s.ms >= 0 ? [0, s.ms] : [2, s.at || 0]; };
  return list.map((u, i) => ({ u, i, r: rank(u) })).sort((x, y) => x.r[0] - y.r[0] || x.r[1] - y.r[1] || x.i - y.i).map((x) => x.u);
}
// One relay up to its first message: done({ relay, ms }), ms -1 when it isn't a working WISP relay.
function tryRelay(relay, done) {
  const t0 = performance.now();
  let ws, over = false;
  const end = (ok) => {
    if (over) return;
    over = true;
    clearTimeout(t);
    if (ws) { ws.onmessage = ws.onerror = null; try { ws.close(); } catch {} }
    done({ relay, ms: ok ? Math.round(performance.now() - t0) : -1 });
  };
  const t = setTimeout(() => end(false), RACE_TIMEOUT);
  try { ws = new WebSocket(relay); } catch { setTimeout(() => end(false)); return; }
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (e) => {
    const b = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : null;
    end(!!b && b.length >= 5 && (b[0] === 3 || b[0] === 5) && !(b[1] | b[2] | b[3] | b[4]));
  };
  ws.onerror = () => end(false);
}
// Resolves to the fastest relay of `list` (null when none answers), and stops there. Callers at the
// same time share one race.
let racing = null;
function fastestRelay(list) {
  racing ??= new Promise((resolve) => {
    const queue = raceOrder([...new Set(list)]), total = queue.length, t0 = performance.now(), results = {};
    let running = 0, won = false;
    const end = (relay) => {
      if (won) return;
      won = true;
      queue.length = 0;
      // Without an answer at all it's this network (offline, a Wi-Fi sign-in page), not the relays: one opening without
      // a network had them all down as dead for a week, and the next downloads took whichever came first.
      if (relay) saveRelayStats(results);
      if (relay) console.log(`[proxyfox.svg] relay race: ${relay} answered first, in ${Math.round(performance.now() - t0)} ms, of ${total} relays`);
      else console.warn(`[proxyfox.svg] none of the ${total} relays answered`);
      resolve(relay);
    };
    const next = () => {
      while (!won && running < RACE_AT_ONCE && queue.length) {
        running++;
        tryRelay(queue.shift(), (r) => {
          running--;
          if (won) return;
          results[r.relay] = { ms: r.ms, at: Date.now() };
          if (r.ms >= 0) return end(r.relay);
          failed.add(r.relay);
          next();
        });
      }
      if (!won && !running && !queue.length) end(null);
    };
    next();
  }).finally(() => { racing = null; });
  return racing;
}
async function checkAllRelays() {
  const stats = relayStats(), now = Date.now();
  const todo = relays().filter((u) => { const st = stats[u]; return !st || now - (st.at || 0) > (st.ms >= 0 ? RELAY_RETEST : RELAY_RETEST_DEAD); });
  for (let i = 0; i < todo.length; i += 2) {
    const batch = await Promise.all(todo.slice(i, i + 2).map((u) => new Promise((r) => tryRelay(u, r))));
    if (!navigator.onLine) return; // they didn't fail, the network went
    saveRelayStats(Object.fromEntries(batch.map((r) => [r.relay, { ms: r.ms, at: Date.now() }])));
    await new Promise((r) => setTimeout(r, 1000));
  }
}
// The relay for a file: the one that last worked (this page load), else the fastest of a new race.
// When it fails, it's left out and the race runs again among the others.
async function viaRelays(name, progress, range) {
  const list = TEST?.relays || relays();
  let last = new Error('no relay left to try');
  for (;;) {
    if (!preferred || failed.has(preferred)) preferred = await fastestRelay(list.filter((r) => !failed.has(r)));
    const relay = preferred;
    if (!relay) throw last;
    const r = await race([relay], name, progress, range);
    if (r.body) return r.body;
    if (r.last) last = r.last;
    if (!failed.has(relay)) throw last; // GitHub's own answer: another relay gets the same
  }
}
// range = [first, last]: only those bytes (partial updates).
async function get(name, progress, range) {
  let last = null;
  try {
    return await viaRelays(name, progress, range);
  } catch (e) {
    last = e;
  }
  if (TEST?.noDirect) throw last;
  const res = await fetch(base() + name, { cache: 'no-store', headers: range ? { Range: `bytes=${range[0]}-${range[1]}` } : {} })
    .catch((e) => { throw new Error(`no relay got it (${last?.message}), nor GitHub directly (${e.message})`); });
  if (res.status !== (range ? 206 : 200)) throw new Error(`GitHub answered ${res.status}`);
  // Read as it arrives, so the loading bar moves on this path too (signedFile gives the total).
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (let r; !(r = await reader.read()).done;) {
    parts.push(r.value);
    got += r.value.length;
    progress?.(got, 0);
  }
  const body = new Uint8Array(got);
  let at = 0;
  for (const p of parts) { body.set(p, at); at += p.length; }
  return body;
}

// The newest signature, checked. Asked for with a fresh address each time, so no cache answers.
async function latestSignature(cache = null) {
  try {
    return await branchSignature();
  } catch (e) {
    if (!beta()) throw e;
    // A device that has the beta keeps it. For a minute or so after each new beta it isn't signed yet
    // (release/status.mjs): a Proxyfox opened then downloaded the stable version, deleted its beta and opened
    // several updates back the next time.
    if (await cache?.match(KEY()).catch(() => null)) throw new Error(`the new beta version isn't ready yet (${e?.message || e})`);
    console.warn(`[proxyfox.svg] the beta version couldn't be had (${e?.message || e}): the stable version this time`);
    betaFailed = true;
    return branchSignature();
  }
}
async function branchSignature() {
  const sig = JSON.parse(new TextDecoder().decode(await get(`proxyfox.html.sig?t=${Date.now()}`)));
  const key = await crypto.subtle.importKey('jwk', PUBLIC_KEY, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const signs = (signature, text) => crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)), new TextEncoder().encode(text));
  const ok = sig?.format === 1 && /^[0-9a-f]{64}$/.test(sig.sha256) && Number.isInteger(sig.size) && await signs(sig.signature, `proxyfox.html\n${sig.sha256}\n${sig.size}\n`);
  if (!ok) throw new Error('proxyfox.html.sig is not signed by Proxyfox');
  // When it was signed (svg/sign.mjs), or '' (a signature from before dates, or with a wrong one).
  const dated = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(sig.signed) && typeof sig.signedSignature === 'string' && await signs(sig.signedSignature, `proxyfox.html\n${sig.sha256}\n${sig.size}\n${sig.signed}\n`);
  sig.signed = dated ? sig.signed : '';
  return sig;
}

// Relays carry the signature, and an old version's is still a real one: a relay could hand out an old
// Proxyfox with holes that are fixed since. A device that keeps a dated version of this branch takes
// nothing signed before it.
async function notOlder(sig, cache) {
  const kept = cache ? await cache.match(KEY()).catch(() => null) : null;
  const have = kept?.headers.get('X-Signed') || '';
  if (have && sig.sha256 !== kept.headers.get('X-Sha256') && sig.signed <= have) throw new Error('the version offered is older than the one on this device: not taken');
  return sig;
}

const isSigned = async (sig, body) => body.length === sig.size && hex(await crypto.subtle.digest('SHA-256', body)) === sig.sha256;

// The file the signature names, checked against it (its own address per version, so a cache
// can't hand back another one). `body` is a download already made, used if it is the signed one.
async function signedFile(sig, progress, body = null) {
  if (body && await isSigned(sig, body)) return body;
  // The total is what the wire carries (gzip through a relay), or the file's size.
  body = await get(`proxyfox.html?v=${sig.sha256.slice(0, 16)}`, (n, total) => progress?.(n, total || sig.size));
  if (!await isSigned(sig, body)) {
    throw new Error('the downloaded proxyfox.html is not the signed one (an update may be going out: try again in a minute)');
  }
  return body;
}

// ------------------------------------------------------------------- partial updates --
// An update for a device that keeps an older proxyfox.html downloads only the parts that changed.
// proxyfox.html.sig lists the new file's parts (svg/sign.mjs: each embedded asset's Base64, and the
// page text between them) with their hashes; parts the kept copy has are taken from it, the others
// are downloaded by byte range, and the rebuilt file must match the signed SHA-256 like any other
// download. An app-only update is about 2 MB instead of the whole 67 MB. If anything doesn't work
// out, the whole file is downloaded.
const PART_GAP = 512 * 1024; // changed parts closer than this are one request (the bytes between too)
const ASSET_OPEN = '<script type="application/octet-stream" data-asset="';
function validParts(sig) {
  if (!Array.isArray(sig.parts) || !sig.parts.length || sig.parts.length > 1000) return false;
  let at = 0;
  for (const p of sig.parts) {
    if (p?.at !== at || !Number.isInteger(p.len) || p.len <= 0 || !/^[0-9a-f]{64}$/.test(p.sha256)) return false;
    at += p.len;
  }
  return at === sig.size;
}
// The parts of a kept copy from before parts were kept with it: cut the way svg/sign.mjs cuts.
async function partsOf(blob) {
  const CH = 1 << 22;
  const cuts = [0];
  for (let pos = 0; pos < blob.size;) {
    const text = await ascii(blob, pos, Math.min(blob.size, pos + CH));
    const tag = text.indexOf(ASSET_OPEN);
    const gt = tag < 0 ? -1 : text.indexOf('>', tag + ASSET_OPEN.length);
    if (gt < 0) {
      if (pos + CH >= blob.size) break;
      pos = tag > 0 ? pos + tag : pos + CH - ASSET_OPEN.length; // a tag cut by the chunk's end is read again whole
      continue;
    }
    const start = pos + gt + 1;
    let end = -1;
    for (let q = start; q < blob.size && end < 0; q += CH) {
      const i = (await ascii(blob, q, Math.min(blob.size, q + CH))).indexOf('<'); // Base64 has none: this opens </script>
      if (i >= 0) end = q + i;
    }
    if (end < 0) break;
    cuts.push(start, end);
    pos = end;
  }
  cuts.push(blob.size);
  const parts = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const at = cuts[i], len = cuts[i + 1] - cuts[i];
    if (len > 0) parts.push({ at, len, sha256: hex(await crypto.subtle.digest('SHA-256', await blob.slice(at, at + len).arrayBuffer())) });
  }
  return parts;
}
async function partialFile(sig, kept, progress) {
  if (!validParts(sig)) return null;
  const old = await kept.blob();
  let oldParts = null;
  try { oldParts = JSON.parse(kept.headers.get('X-Parts') || 'null'); } catch {}
  if (!Array.isArray(oldParts)) oldParts = await partsOf(old);
  const have = new Map(oldParts.map((p) => [`${p.sha256}:${p.len}`, p]));
  const pieces = sig.parts.map((p) => {
    const k = have.get(`${p.sha256}:${p.len}`);
    return k ? { at: p.at, len: p.len, blob: old.slice(k.at, k.at + k.len) } : { at: p.at, len: p.len };
  });
  const ranges = [];
  for (const p of pieces) {
    if (p.blob) continue;
    const r = ranges.at(-1);
    if (r && p.at - (r.at + r.len) < PART_GAP) r.len = p.at + p.len - r.at;
    else ranges.push({ at: p.at, len: p.len });
  }
  const need = ranges.reduce((n, r) => n + r.len, 0);
  if (!ranges.length || need > sig.size / 2) return null; // mostly new: the whole file (gzip) is cheaper
  let done = 0;
  for (const r of ranges) {
    r.data = await get(`proxyfox.html?v=${sig.sha256.slice(0, 16)}`, (n) => progress?.(done + n, need), [r.at, r.at + r.len - 1]);
    if (r.data.length !== r.len) throw new Error(`got ${r.data.length} of ${r.len} bytes`);
    done += r.len;
  }
  const out = [];
  let pos = 0, ri = 0;
  for (const p of pieces) {
    if (p.at < pos) continue; // inside a downloaded range
    const r = ranges[ri];
    if (r && r.at === p.at) { out.push(r.data); pos = r.at + r.len; ri++; }
    else { out.push(p.blob); pos = p.at + p.len; }
  }
  const body = new Uint8Array(await new Blob(out).arrayBuffer());
  if (!await isSigned(sig, body)) throw new Error('the rebuilt proxyfox.html is not the signed one');
  console.log(`[proxyfox.svg] partial update: downloaded ${(need / 1048576).toFixed(1)} MB of ${(sig.size / 1048576).toFixed(1)} MB`);
  return body;
}
// A new version: only what changed when this device keeps an older one, else the whole file.
async function newVersion(sig, kept, progress) {
  if (kept) {
    try {
      const body = await partialFile(sig, kept, progress);
      if (body) return body;
    } catch (e) {
      console.warn('[proxyfox.svg] partial update failed, downloading the whole file:', e?.message || e);
    }
  }
  return signedFile(sig, progress);
}

async function openCache() {
  try { return await caches.open(CACHE); } catch { return null; } // none on file:// and some hosts
}
async function keep(cache, sig, body, again) {
  if (!cache) return;
  try {
    const headers = { 'Content-Type': 'text/html', 'X-Sha256': sig.sha256 };
    if (sig.signed) headers['X-Signed'] = sig.signed; // notOlder
    if (validParts(sig)) headers['X-Parts'] = JSON.stringify(sig.parts); // for the next partial update
    await cache.put(KEY(), new Response(body, { headers }));
    if (!TEST) await cache.delete(OTHER_KEY()).catch(() => {}); // the other branch's copy isn't needed now
  } catch (e) {
    // Patch 78: no room for the new copy beside the old one, on a nearly full device. The old version
    // opened again each time, and each time the update was downloaded again. With the old one gone it
    // fits, if the browser says so.
    if (!again && e?.name === 'QuotaExceededError') {
      const old = await cache.match(KEY()).catch(() => null), size = (body.size ?? body.length) * 1.05;
      const { quota = 0, usage = 0 } = await navigator.storage?.estimate?.().catch(() => ({})) || {};
      const freed = old ? await old.blob().then((b) => b.size, () => size) : 0;
      if (old && quota - usage + freed > size) {
        await cache.delete(KEY()).catch(() => {});
        return keep(cache, sig, body, true);
      }
    }
    console.warn('[proxyfox.svg] not kept on this device:', e?.message || e);
  }
}

// The loading bar: while Proxyfox downloads (or, from this device, starts); gone once it shows.
function progressBar(n, total) {
  $('pf-progress').style.display = 'flex';
  const pct = total ? Math.min(n >= total ? 100 : 99, (n / total) * 100) : 0;
  $('pf-bar').style.width = `${pct}%`;
}
// ------------------------------------------------------------------ light copy --
// proxyfox.html keeps its engine files (gecko.wasm, chrome-assets.tar, ...) on this device after the
// first start (its engine-cache.js, in the site's private storage, OPFS: the same storage as this
// page's, which the frame shares). Then most of the 87 MB it is made of is Base64 it won't read,
// but the browser still has to parse it. So the frame gets a light copy: the page with the content
// of those blocks left out, like the website's service worker does (sw.js). A block is left out
// only if its file is there and passes the same check the page makes (size and 16 samples hashed),
// so the page finds every file it needs. The pieces are slices of the kept copy: nothing is copied.
const ENGINE_DIR = 'proxyfox-engine-cache';
const ENGINE_ASSETS = ['chrome-assets.tar', 'gecko.wasm', 'ublock.tar', 'emoji.ttf', 'fonts.tar'];
const OPTS_KEY = 'firefox-html-opts-v2'; // the page's options: engineCache false turns its cache off
const MANIFEST_TAG = '<script type="application/json" id="asset-manifest">';
const ASSET_TAG = '<script type="application/octet-stream" data-asset="';
const ascii = async (blob, from, to) => new TextDecoder('latin1').decode(await blob.slice(from, to).arrayBuffer());
async function samplesOk(file, size, expected) {
  const n = size, s = Math.min(64 * 1024, n);
  const buf = new Uint8Array(16 * s + 8);
  for (let i = 0; i < 16; i++) {
    const at = Math.floor((n - s) * i / 15);
    buf.set(new Uint8Array(await file.slice(at, at + s).arrayBuffer()), i * s);
  }
  new DataView(buf.buffer).setFloat64(16 * s, n);
  return hex(await crypto.subtle.digest('SHA-256', buf)) === expected;
}
async function lighten(full) {
  try {
    // The page keeps engine files only when it runs from a website (not from a file on disk).
    if (!/^https?:\/\//.test(location.origin) || !navigator.storage?.getDirectory) return full;
    try { if (JSON.parse(localStorage.getItem(OPTS_KEY) || '{}').engineCache === false) return full; } catch {}
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(ENGINE_DIR);
    const kept = JSON.parse(await (await (await dir.getFileHandle('meta.json')).getFile()).text());
    // Format 2 (update 87) only adds the list of the files inside each tar: the same files, the same check.
    if (![1, 2].includes(kept?.format) || !kept.files) return full;
    const head = await ascii(full, 0, 1 << 20);
    const m = head.indexOf(MANIFEST_TAG);
    if (m < 0) return full;
    const mEnd = head.indexOf('<', m + MANIFEST_TAG.length);
    const assets = JSON.parse(head.slice(m + MANIFEST_TAG.length, mEnd)).assets;
    // latin1 keeps one character per byte, so positions in the text are positions in the file.
    const parts = [];
    let pos = mEnd, from = 0;
    for (;;) {
      const near = await ascii(full, pos, pos + 256);
      const t = near.indexOf(ASSET_TAG);
      if (t < 0) break;
      const close = near.indexOf('>', t);
      const name = near.slice(t + ASSET_TAG.length).split('"')[0];
      const a = assets[name];
      // A block's length in the file: Base64's from its size; since update 70 (7-bit ASCII) the
      // manifest gives it.
      const len = a?.encoding === 'base64' ? 4 * Math.ceil(a.stored / 3) : a?.encodedLength;
      if (close < 0 || !a || !Number.isInteger(len)) break;
      const start = pos + close + 1, end = start + len;
      if ((await ascii(full, end, end + 9)) !== '</script>') break; // not laid out as expected: stop here
      const entry = kept.files[a.sha256Raw];
      if (ENGINE_ASSETS.includes(name) && entry?.name === name && entry.size === a.size) {
        const file = await (await dir.getFileHandle(a.sha256Raw)).getFile().catch(() => null);
        if (file?.size === a.size && await samplesOk(file, a.size, entry.samples)) {
          parts.push(full.slice(from, start));
          from = end;
        }
      }
      pos = end;
    }
    if (!parts.length) return full;
    parts.push(full.slice(from));
    const light = new Blob(parts, { type: 'text/html' });
    console.log(`[proxyfox.svg] light copy: ${(light.size / 1048576).toFixed(1)} MB instead of ${(full.size / 1048576).toFixed(1)} MB (engine files are on this device)`);
    return light;
  } catch {
    return full; // no engine files kept (yet), or no storage here
  }
}

let running = ''; // the SHA-256 of the proxyfox.html the frame runs
let shown = ''; // the address of the page in the frame
async function show(body, sha256 = '') {
  const frame = $('pf-frame');
  const full = body instanceof Blob ? body : new Blob([body], { type: 'text/html' });
  const old = shown;
  running = sha256;
  shown = URL.createObjectURL(await lighten(full));
  // In place of the old page, not after it. As a step of its own in the tab's history, the
  // browser's Back went to the old page after an update, whose address is gone ("Your file couldn't be accessed").
  if (old) frame.contentWindow.location.replace(shown);
  else frame.src = shown;
  if (old) setTimeout(() => URL.revokeObjectURL(old), 10000);
  frame.addEventListener('load', () => {
    $('pf-progress').style.display = 'none';
    try { frame.focus(); } catch {}
  }, { once: true });
}

// Installable app (PWA): loader-sw.js keeps this page so the installed app opens without a network.
// Its scope is /loader (loader.html, loader.svg): sw.js keeps the rest of the site.
//
// It also gives Proxyfox real threads: Proxyfox is multi-threaded (and keeps its profile) only on a
// cross-origin isolated page, which takes COOP/COEP headers that some hosts (GitHub Pages, a CDN
// pull zone) don't send. loader-sw.js adds them to the loader page it serves; on the first visit
// there is no worker yet, so once it is active the page reloads once under it.
async function registerAppWorker() {
  if (TEST || !/^https?:$/.test(location.protocol) || !navigator.serviceWorker) return;
  // "Reloaded once already", for this page only and only for a few seconds: Chrome can give a page
  // back an older sessionStorage when it switches to or from cross-origin isolation, and a flag left
  // there by another loader page of the site (or an earlier visit) kept this one from reloading.
  const FLAG = 'proxyfox-svg-isolating:' + location.pathname;
  const reloadedJustNow = () => Date.now() - Number(sessionStorage.getItem(FLAG) || 0) < 15000;
  try {
    // A copy hosted under another name (index.html, game.svg, or a folder's address) isn't under
    // /loader: its worker then covers that page itself, so it gets real threads too.
    const name = location.pathname.slice(location.pathname.lastIndexOf('/') + 1);
    const scope = name.startsWith('loader') ? new URL('loader', location.href).pathname : location.pathname;
    const reg = await navigator.serviceWorker.register(new URL('loader-sw.js', location.href), { scope });
    if (globalThis.crossOriginIsolated) { sessionStorage.removeItem(FLAG); return; }
    if (reloadedJustNow()) { sessionStorage.removeItem(FLAG); return; } // reloaded once already
    // Patch 78: a filter that lets one of the worker's files hang kept this waiting, with an empty page.
    await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 5000))]);
    if (!reg.active) return;
    sessionStorage.setItem(FLAG, String(Date.now()));
    location.reload();
    await new Promise(() => {}); // the reload takes over
  } catch (e) {
    // Most often: loader-sw.js wasn't uploaded next to this file (Prоxyfox's Threads line says so too).
    console.warn('[proxyfox.svg] app worker not registered (single-threaded here; upload loader-sw.js next to this file for threads):', e?.message || e);
  }
}

// Update now (Proxyfox's Check for updates, inside this frame): Proxyfox can't replace itself here, so
// it asks this page, which gets the newest signed proxyfox.html (the one the background check already
// downloaded, or now, through the relays), keeps it and restarts the frame with it. Proxyfox shows the
// progress it's sent: proxyfox-update-started, -progress { got, total }, -ready, -none, -error { message }.
let background = null; // the background update check of this open (start)
let backgroundProgress = null; // set while Update now waits for that download
let updating = false;
addEventListener('message', async (e) => {
  const frame = $('pf-frame');
  if (e.source !== frame.contentWindow || e.data?.type !== 'proxyfox-update' || updating) return;
  const tell = (m) => { try { frame.contentWindow?.postMessage(m, '*'); } catch {} };
  updating = true;
  // Every relay gets another chance. Opened without a network (the installed loader), the check at
  // the start had marked them all as failed for as long as the page was open, so Update now failed later too
  // where only the relays reach GitHub.
  failed.clear();
  tell({ type: 'proxyfox-update-started' });
  try {
    const progress = (got, total) => tell({ type: 'proxyfox-update-progress', got, total });
    backgroundProgress = progress;
    await background; // a download already going: let it finish instead of starting a second
    betaFailed = false; // asked for again, not given up on until the page is reloaded
    const cache = await openCache();
    const sig = await latestSignature(cache);
    if (sig.sha256 === running) { tell({ type: 'proxyfox-update-none' }); return; }
    await notOlder(sig, cache);
    const kept = await keptCopy(cache);
    let body = kept && kept.headers.get('X-Sha256') === sig.sha256 ? await kept.blob().catch(() => null) : null;
    if (!body) {
      body = await newVersion(sig, kept && await keptCopy(cache), (n, total) => progress(n, total || sig.size));
      await keep(cache, sig, body);
    }
    tell({ type: 'proxyfox-update-ready' });
    await show(body, sig.sha256);
  } catch (err) {
    tell({ type: 'proxyfox-update-error', message: err?.message || String(err) });
  } finally {
    backgroundProgress = null;
    updating = false;
  }
});

// ------------------------------------------------------------------- activity --
// The activity report (pr0xyfox.dev's gate, /v, kind loader): every open of this loader, wherever it
// runs (pr0xyfox.dev, a BYOD domain, a copy on another site, a file), with the exact page it is on
// (no fragment, and no query parameter that could be a secret) and the visitor's IP for the map.
// Sent through the relays like the download (a network that blocks pr0xyfox.dev doesn't stop it),
// else straight from the page. Proxyfox reports again when it starts (kind app).
const REPORT = 'https://pr0xyfox.dev/v';
const SECRET_PARAM = /code|token|key|pass|pwd|secret|sess|auth|sig|otp|pin|jwt|cred|login|mail|user|account|phone/i;
function pageAddress() {
  let href = '';
  try { if (window.parent !== window) href = window.parent.location.href; } catch {} // a copy that frames this one
  if (!href) href = location.href;
  try {
    const u = new URL(href);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    for (const k of [...new Set(u.searchParams.keys())]) if (SECRET_PARAM.test(k)) u.searchParams.delete(k);
    return u.origin + u.pathname + u.search;
  } catch { return ''; }
}
// The visitor's IP as websites see it: asked straight from this page (through a relay it would be the
// relay's), from several "what is my IP" sites at once; the first good answer wins.
const IP_SITES = ['https://api.ipify.org?format=json', 'https://api64.ipify.org?format=json', 'https://ipinfo.io/json', 'https://api.ip.sb/jsonip', 'https://api.seeip.org/jsonip', 'https://ipwho.is/'];
async function lookUpIp() {
  try {
    return await Promise.any(IP_SITES.map(async (url) => {
      const res = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(6000) });
      const ip = res.ok ? String((await res.json())?.ip || '') : '';
      if (!/^[0-9a-f.:]{3,45}$/i.test(ip)) throw new Error('no IP');
      return ip;
    }));
  } catch {
    return '';
  }
}
async function reportOpen() {
  if (TEST) return;
  try {
    const page = pageAddress();
    const src = page ? new URL(page).hostname : location.protocol === 'file:' ? 'file' : 'loader';
    const url = `${REPORT}?${new URLSearchParams({ kind: 'loader', ip: await lookUpIp(), src, page })}`;
    for (const relay of relays().slice(0, 3)) {
      try {
        const r = await httpsGet(relay, url, null, { signal: AbortSignal.timeout(15000) });
        if (r.status < 500) return;
      } catch {}
    }
    await fetch(url, { cache: 'no-store', credentials: 'omit' });
  } catch (e) {
    console.warn('[proxyfox.svg] activity report not sent:', e?.message || e);
  }
}

async function start() {
  await registerAppWorker();
  void reportOpen();
  const cache = await openCache();
  const kept = await keptCopy(cache);
  // Patch 78: a kept copy the browser can't read any more ended it here, with an empty page at every
  // open. It's thrown out, and Proxyfox is downloaded as the first time.
  const copy = await kept?.blob().catch((e) => { console.warn("[proxyfox.svg] the kept copy can't be read:", e?.message || e); return null; });
  if (kept && !copy) await cache.delete(KEY()).catch(() => {});
  if (copy) {
    progressBar(1, 1);
    await show(copy, kept.headers.get('X-Sha256') || '');
    // A newer signed file for the next open, in the background (Update now in Proxyfox uses it).
    background = (async () => {
      const sig = await notOlder(await latestSignature(cache), cache);
      if (sig.sha256 !== kept.headers.get('X-Sha256')) {
        const old = await keptCopy(cache); // kept was read to start it: read again
        await keep(cache, sig, await newVersion(sig, old, (n, total) => backgroundProgress?.(n, total)));
        console.log('[proxyfox.svg] a newer Proxyfox was downloaded; it opens next time');
      }
    })().catch((e) => console.warn('[proxyfox.svg] update check failed:', e?.message || e));
    await background;
    return;
  }
  try {
    progressBar(0, 0);
    // The signature and the file at once: the file's address changes every 5 minutes (so caches
    // between here and GitHub can serve it, yet not for long); if it isn't the signed one after all
    // (an update going out), the signed one is downloaded by its own address.
    let size = 0;
    const early = get(`proxyfox.html?b=${Math.floor(Date.now() / 300000)}`, (n, total) => progressBar(n, total || size))
      .catch((e) => { console.warn('[proxyfox.svg] early download failed:', e?.message || e); return null; });
    const sig = await latestSignature();
    size = sig.size;
    const body = await signedFile(sig, progressBar, await early);
    progressBar(1, 1);
    // Shown first; kept on the device (an 87 MB write) while it starts.
    await show(body, sig.sha256);
    await keep(cache, sig, body);
  } catch (e) {
    console.error(`[proxyfox.svg] Proxyfox couldn't be downloaded: ${e?.message || e}`);
    $('pf-bar').style.width = '100%';
    $('pf-bar').style.background = '#d03b3b'; // red: it failed (the console says why)
  }
}

// After the downloads: every relay gets tried in the background, so the next open's race knows them.
void start().finally(() => setTimeout(() => void checkAllRelays(), 20000));
