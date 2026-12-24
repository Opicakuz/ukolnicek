/* Úkolníček – instalace na telefon nebo počítač (PWA)
 * Vloží do stránky manifest a ikony (pokud je nemáš v index.php), zaregistruje service worker (sw.js) a ukáže okno „Aplikace“
 * s návodem a, když to prohlížeč umí, rovnou s tlačítkem „Nainstalovat“. */
'use strict';

const Pwa = (() => {
  let deferred = null;     // událost beforeinstallprompt (Chrome, Edge, Android)
  let inited = false;
  let installed = false;

  const standalone = () => {
    try { return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true; } catch (e) { return false; }
  };

  function addTag(tag, attrs, test) {
    if (document.head.querySelector(test)) return;   // už je v index.php
    const el = document.createElement(tag);
    for (const k of Object.keys(attrs)) el.setAttribute(k, attrs[k]);
    document.head.appendChild(el);
  }

  function init() {
    if (inited) return;
    inited = true;
    // Manifest se stahuje s přihlášením (Cloudflare Access), proto crossorigin="use-credentials".
    addTag('link', { rel: 'manifest', href: 'manifest.php', crossorigin: 'use-credentials' }, 'link[rel="manifest"]');
    addTag('link', { rel: 'apple-touch-icon', href: 'assets/pwa/apple-touch-icon.png' }, 'link[rel="apple-touch-icon"]');
    addTag('meta', { name: 'theme-color', content: '#377D69' }, 'meta[name="theme-color"]');
    addTag('meta', { name: 'mobile-web-app-capable', content: 'yes' }, 'meta[name="mobile-web-app-capable"]');
    addTag('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }, 'meta[name="apple-mobile-web-app-capable"]');
    addTag('meta', { name: 'apple-mobile-web-app-title', content: 'zmrT' }, 'meta[name="apple-mobile-web-app-title"]');
    addTag('meta', { name: 'apple-mobile-web-app-status-bar-style', content: 'default' }, 'meta[name="apple-mobile-web-app-status-bar-style"]');
    window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; });
    window.addEventListener('appinstalled', () => { installed = true; deferred = null; try { toast('Aplikace je nainstalovaná.'); } catch (e) { /* ignoruj */ } });
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('sw.js').catch(() => { /* bez service workeru aplikace funguje dál, jen se nedá nainstalovat */ });
    }
  }

  function platform() {
    const ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
    if (/Android/.test(ua)) return 'android';
    return 'desktop';
  }

  function openDialog_() {
    const pf = platform();
    const how = {
      ios: `<ol><li>Otevři úkolník v <strong>Safari</strong> (v jiném prohlížeči to na iPhonu nejde).</li>
        <li>Klepni na tlačítko <strong>Sdílet</strong> (čtvereček se šipkou nahoru).</li>
        <li>Vyber <strong>Přidat na plochu</strong> a potvrď.</li></ol>`,
      android: `<ol><li>Otevři úkolník v <strong>Chrome</strong>.</li>
        <li>Klepni na <strong>⋮</strong> (menu vpravo nahoře).</li>
        <li>Vyber <strong>Nainstalovat aplikaci</strong> (nebo <strong>Přidat na plochu</strong>).</li></ol>`,
      desktop: `<ol><li>V <strong>Chrome</strong> nebo <strong>Edge</strong> klikni na ikonku instalace na konci adresního řádku (monitor se šipkou), nebo v menu vyber <strong>Instalovat zmrT</strong>.</li>
        <li>V Safari na Macu: <strong>Soubor → Přidat do Docku</strong>.</li></ol>`,
    }[pf];
    const can = !!deferred && !installed;
    openDialog(`
      <h3>Aplikace na telefon i počítač</h3>
      ${standalone() ? '<p class="pwa-now">✓ Právě běžíš v nainstalované aplikaci.</p>' : ''}
      <p class="hint">Úkolník se dá nainstalovat jako aplikace: má vlastní ikonu na ploše, otevírá se na celou obrazovku bez adresního řádku a načítá se rychleji.
        Pořád je to stejný úkolník, přihlašuješ se stejně a data jsou na serveru.</p>
      ${can ? '<div class="actions pwa-act"><button class="btn primary" id="pwa-install">Nainstalovat teď</button></div>' : ''}
      <h4 class="pwa-h">${pf === 'ios' ? 'iPhone / iPad' : pf === 'android' ? 'Android' : 'Počítač'}: jak na to</h4>
      <div class="pwa-how">${how}</div>
      <p class="hint">Instalace potřebuje zabezpečené spojení (https), kterým úkolník na oddiltitio.cz běží.</p>
      <div class="actions"><button class="btn" id="pwa-close">Zavřít</button></div>`);
    $('#pwa-close').onclick = closeDialog;
    const b = $('#pwa-install');
    if (b) b.onclick = async () => {
      const ev = deferred;
      if (!ev) return;
      deferred = null;
      closeDialog();
      try { ev.prompt(); await ev.userChoice; } catch (e) { /* ignoruj */ }
    };
  }

  init();
  return { init, openDialog: openDialog_, canInstall: () => !!deferred };
})();
