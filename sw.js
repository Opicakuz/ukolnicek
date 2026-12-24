/* Úkolníček – service worker (instalace jako aplikace a offline režim)
 *
 * Co dělá: zrychlí načítání (verzované soubory z assets/ si pamatuje) a pamatuje si i samotnou stránku (index.php), takže se
 * aplikace otevře i bez internetu. Data úkolů a frontu offline změn si hlídá assets/offline.js v prohlížeči (IndexedDB),
 * service worker je jen doveze k zařízení.
 * Co nedělá: api.php se tady nikdy nekešuje (dotazy na něj jdou rovnou na server), takže nic nezastará.
 * Soubor musí ležet ve stejné složce jako index.php. */
'use strict';

const CACHE = 'zmrt-assets-v1';
const PAGES = 'zmrt-pages-v1';   // kopie stránky index.php pro start bez internetu
const BASE = new URL('./', self.registration.scope).pathname;   // např. /zmrt/
const SHELL = new Request(new URL(BASE, self.location.origin).href);   // klíč uložené stránky (bez parametrů v adrese)
const isShell = url => url.pathname === BASE || url.pathname === BASE + 'index.php';

const OFFLINE = `<!doctype html><html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#377D69"><title>Bez připojení</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#EEF8F4;color:#1b2a25;font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center;padding:24px}
main{max-width:420px}h1{color:#27594A;font-size:26px;margin:0 0 8px}p{margin:0 0 18px;color:#587068}
button{font:inherit;font-weight:700;background:#27594A;color:#fff;border:0;border-radius:12px;padding:12px 24px;cursor:pointer}</style></head>
<body><main><h1>Jsi offline</h1><p>Úkolníček potřebuje internet, aby ukázal čerstvé úkoly. Připoj se a zkus to znovu.</p>
<button type="button" onclick="location.reload()">Zkusit znovu</button></main></body></html>`;

self.addEventListener('install', e => {
  self.skipWaiting();
  // Hned při instalaci si uložíme stránku, ať se aplikace otevře bez internetu i po prvním načtení (když to nevyjde, uloží se při dalším otevření).
  e.waitUntil(fetch(SHELL.url, { credentials: 'same-origin' }).then(async res => {
    if (res.ok && res.type === 'basic') await (await caches.open(PAGES)).put(SHELL, res);
  }).catch(() => { /* nic se neděje */ }));
  // Dotazy na api.php, kalendar.php a manifest.php jdou rovnou na server a service worker se kvůli nim ani nebudí. Díky tomu se
  // uložení zobrazení těsně před zavřením stránky (pagehide) neztratí. Starší prohlížeče tohle neumí a nic se neděje.
  if (typeof e.addRoutes === 'function') {
    e.waitUntil(Promise.resolve().then(() => e.addRoutes([
      { condition: { urlPattern: { pathname: BASE + 'api.php' } }, source: 'network' },
      { condition: { urlPattern: { pathname: BASE + 'kalendar.php' } }, source: 'network' },
      { condition: { urlPattern: { pathname: BASE + 'manifest.php' } }, source: 'network' },
    ])).catch(() => { /* bez směrování to funguje také, jen pomaleji */ }));
  }
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE && k !== PAGES) await caches.delete(k);
    await self.clients.claim();
  })());
});

/** Soubor s ?v=… se nikdy nemění (nová verze má jiné číslo), proto se bere z paměti; stará verze téhož souboru se z paměti smaže. */
async function cacheFirst(req, url) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') {
    cache.put(req, res.clone());
    for (const k of await cache.keys()) {
      const ku = new URL(k.url);
      if (ku.pathname === url.pathname && ku.search !== url.search) cache.delete(k);
    }
  }
  return res;
}

/** Soubory bez čísla verze (někdo je změnil ručně): vždy ze sítě, z paměti jen když není internet. */
async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        // Čerstvá stránka se uloží (jen úspěšná, z tohoto serveru; přesměrování na přihlášení Cloudflare Access se neukládá).
        if (isShell(url) && res.ok && res.type === 'basic') (await caches.open(PAGES)).put(SHELL, res.clone());
        return res;
      } catch (err) {
        // Bez internetu: uložená stránka (aplikace si data a změny řeší sama), a když ji ještě nemáme, srozumitelná hláška.
        const hit = isShell(url) ? await (await caches.open(PAGES)).match(SHELL) : null;
        return hit || new Response(OFFLINE, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      }
    })());
    return;
  }
  if (url.pathname.startsWith(BASE + 'assets/')) {
    e.respondWith(url.searchParams.has('v') ? cacheFirst(req, url) : networkFirst(req));
  }
  // všechno ostatní (api.php, kalendar.php, manifest.php …) jde rovnou na server
});
