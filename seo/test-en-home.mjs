/* The GLOBAL storefront's design system and home (2026-10 redesign).
 *
 * The home (index.html) is hand-written; every other English page comes
 * from seo/build-en-pages.mjs. These tests hold the two together — one header,
 * one payment-status bar, one footer — and pin what the home may and may not
 * carry: no price in the HTML, no catalogue read, no external resource, only
 * destinations and guides that exist.
 *
 * Run: node --test seo/test-en-home.mjs
 */
import { CLAIM_GUARDS } from './claim-guards.mjs';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { header, twin, PAYBAR, FOOTER, LOGO, POPULAR, FONT_PRELOAD } from './build-en-pages.mjs';
import { EN_GUIDES } from './guides-en.mjs';
import { snapshots as legalVersions } from './legal-archive.mjs';
import { COUNTRY_PAGES } from './catalogue-page-count.mjs';
import { isLegacyRedirectFile } from './build-legacy-redirects.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const HOME = read('index.html');
const I18N_EN = createRequire(import.meta.url)(join(ROOT, 'assets/site-i18n.js')).DICT.en;

function htmlUnder(dir, out = []) {
  for (const d of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (d.isDirectory()) htmlUnder(`${dir}/${d.name}`, out);
    else if (d.name.endsWith('.html')) out.push(`${dir}/${d.name}`);
  }
  return out;
}
// EN-root migration (2026-11-07): the English pages are the root home, /destinations/, /guides/ and the legal pages in en/.
const PAGES = ['index.html', ...htmlUnder('destinations'), ...htmlUnder('guides'), ...htmlUnder('en')].filter((p) => !isLegacyRedirectFile(p));   // not the old addresses' redirect pages
const DESTINATIONS = [...read('en/destinations.js').matchAll(/iso: "([A-Z]{2})", slug: "([a-z0-9-]+)"/g)]
  .map((m) => ({ iso: m[1], slug: m[2] }));

/* ------------------------------------------------------------ one chrome */

test('the home carries the generator\'s header, payment bar and footer, verbatim', () => {
  assert.ok(HOME.includes(header(twin({ kind: 'home' }))), 'header (the language switch to every published language\'s home)');
  assert.ok(HOME.includes(PAYBAR), 'payment-status bar');
  assert.ok(HOME.includes(FOOTER), 'footer');
  assert.ok(HOME.includes(FONT_PRELOAD), 'font preload');
  // The rule can fire: a one-character drift is caught.
  assert.equal(HOME.includes(FOOTER.replace('Help', 'Hlp')), false);
});

test('every English page has the same header shape, the same footer, and the payment bar', () => {
  // The storefront pages (home, list, one per catalogue country, three region pages, guides list, five guides)
  // + the legal documents: Privacy (LEGAL-1), Terms and Refund (LEGAL-3); + the permanent copy of each of their versions (LEGAL-5)
  assert.equal(PAGES.length, COUNTRY_PAGES + 14 + legalVersions().length); // + the three region pages (seo/regions.mjs)
  for (const p of PAGES) {
    const h = read(p);
    assert.ok(h.includes(FOOTER), `${p}: footer`);
    assert.ok(h.includes(LOGO), `${p}: logo`);
    assert.match(h, /<header class="site-header">/, p);
    assert.match(h, /<details class="mnav">\s*<summary aria-label="Menu">/, `${p}: the mobile menu`);
    // Since the guides redesign (owner's decision, 2026-10-05) the guides carry
    // it too: every English page states that payment is not available yet.
    assert.ok(h.includes(PAYBAR), `${p}: the payment bar`);
  }
});

test('the mobile menu offers exactly the desktop links, plus the language switch', () => {
  const desk = [...HOME.slice(HOME.indexOf('<nav class="nav"'), HOME.indexOf('</nav>')).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  const panel = HOME.slice(HOME.indexOf('<nav class="mnav-panel"'), HOME.indexOf('</nav>', HOME.indexOf('<nav class="mnav-panel"')));
  const mob = [...panel.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(desk, ['/destinations/', '/#how', '/#compat', '/guides/']);
  assert.deepEqual(mob, [...desk, '/ru/', '/es/', '/de/', '/fr/', '/zh/', '/ko/'], 'plus every other published language\'s home (RU, ES, DE, FR, ZH, KO)');
});

/* ------------------------------------------------------------ what the home shows */

test('popular destinations are real pages with real flags, in the declared order', () => {
  const tiles = [...HOME.matchAll(/<a class="dest-tile" href="\/destinations\/([a-z0-9-]+)\/"><img class="flag" src="\/assets\/flags\/([a-z]{2})\.svg"[^>]*><span><b>([^<]+)<\/b>/g)]
    .map((m) => ({ slug: m[1], iso: m[2].toUpperCase(), name: m[3] }));
  assert.deepEqual(tiles, POPULAR.map((c) => ({ slug: c.slug, iso: c.iso, name: c.name })));
  for (const c of POPULAR) {
    assert.ok(existsSync(join(ROOT, `destinations/${c.slug}/index.html`)), `${c.slug} has an English page`);
    assert.ok(DESTINATIONS.some((d) => d.iso === c.iso && d.slug === c.slug), `${c.slug} is ${c.iso} in the destination list`);
  }
});

test('every link on the home lands on a file that exists', () => {
  const hrefs = [...HOME.matchAll(/href="(\/[^"#?]*)/g)].map((m) => m[1]);
  assert.ok(hrefs.length > 30);
  for (const h of hrefs) {
    const file = h.endsWith('/') ? `${h}index.html` : h;
    assert.ok(existsSync(join(ROOT, file.slice(1))), `${h} does not exist`);
  }
  for (const src of [...HOME.matchAll(/src="(\/[^"?]+)/g)].map((m) => m[1])) {
    assert.ok(existsSync(join(ROOT, src.slice(1))), `${src} does not exist`);
  }
});

test('the guide cards are the five guides, with their own titles and blurbs', () => {
  const cards = [...HOME.matchAll(/<a class="guide-card" href="\/guides\/([a-z]+)\/"><b>([^<]+)<\/b><span>([^<]+)<\/span>/g)]
    .map((m) => [m[1], m[2], m[3]]);
  const esc = (s) => s.replace(/&/g, '&amp;');
  assert.deepEqual(cards, EN_GUIDES.map((g) => [g.slug, esc(g.h1), esc(g.blurb)]));
});

test('the home shows no price and reads no catalogue', () => {
  const body = HOME.slice(HOME.indexOf('<body'));
  assert.doesNotMatch(body, /\$\s?\d|\bUSD\s?\d|\d\s?USD\b/, 'no amount in the HTML: prices live on the country pages');
  assert.match(HOME, /connect-src 'none'/, 'and the CSP lets it call nothing');
  assert.doesNotMatch(HOME, /global-catalog\.js|magic-net\.js|checkout\.js/);
});

test('the search: one labelled field and one button, results as links, a no-JS way round', () => {
  assert.match(HOME, /<label for="q" data-i18n="site\.chooseCountry">Where are you going\?<\/label>/);
  assert.match(HOME, /<input type="text" id="q"/);
  assert.match(HOME, /<button type="button" class="btn" id="qGo" data-i18n="home\.find">Find plans<\/button>/);
  assert.match(HOME, /<noscript><p class="note nojs-search">[^<]*<a href="\/destinations\/">Browse all destinations<\/a>/);
  const APP = read('en/app.js');
  assert.match(APP, /first\.click\(\)/, 'the best match is followed as a click, never by assigning a location');
  assert.match(APP, /\/\^\[A-Z\]\{2\}\$\/\.test\(d\.iso\)/, 'the flag path is built from a checked ISO code');
});

/* ------------------------------------------------------------ words */

test('every new English string exists, and none promises what the shop cannot stand behind', () => {
  const keys = [...new Set([...HOME.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1])
    .concat([...HOME.matchAll(/data-i18n-attr="[^":]+:([^"]+)"/g)].map((m) => m[1])))];
  const missing = keys.filter((k) => !Object.prototype.hasOwnProperty.call(I18N_EN, k));
  assert.deepEqual(missing, []);
  const homeKeys = Object.keys(I18N_EN).filter((k) => /^(home|footer|nav|preview)\./.test(k));
  const CLAIM = CLAIM_GUARDS.en.marketing.re;   // seo/claim-guards.mjs
  // A document's NAME is not a promise: «Refund Policy» names the published page (LEGAL-3), it offers nothing.
  const DOCUMENT_NAMES = new Set(['footer.terms', 'footer.refund', 'footer.privacy']);
  for (const k of homeKeys.filter((x) => !DOCUMENT_NAMES.has(x))) assert.doesNotMatch(I18N_EN[k], CLAIM, `${k}: «${I18N_EN[k]}»`);
  assert.equal(CLAIM.test('Fast support 24/7'), true, 'the rule can fire');
  // And the markup's static text is held to the same rule.
  const text = HOME.slice(HOME.indexOf('<main'))
    .replace(/<a href="\/en\/(terms|refund|privacy)\/"[^>]*>[^<]*<\/a>/g, ' ')   // a document's name, not a promise
    .replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(text, CLAIM);
});

/* ------------------------------------------------------------ assets */

test('Inter is self-hosted, licensed, and the only font the stylesheet asks for', () => {
  const CSS = read('assets/site.css');
  const urls = [...CSS.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/["']/g, ''));
  assert.ok(urls.length >= 3, 'latin, latin-ext and cyrillic');
  for (const u of urls) {
    assert.match(u, /^\/assets\/fonts\/inter-(latin|latin-ext|cyrillic)-wght-normal\.woff2$/, u);
    assert.ok(existsSync(join(ROOT, u.slice(1))), u);
  }
  assert.match(read('assets/fonts/OFL.txt'), /SIL Open Font License/);
  assert.match(CSS, /--font:"Inter",/);
});

// An inline SVG image (`url("data:image/svg+xml,…")`, the B1 plan-card icons in en/en.css) is part of the stylesheet:
// it fetches nothing (an SVG used as an image cannot load anything either), and its `xmlns` names the SVG namespace —
// not an address. Only those are set aside; any real address or @import still fails.
const withoutInlineSvg = (css) => css.replace(/url\("data:image\/svg\+xml,[^"]*"\)/g, '');
test('no stylesheet reaches outside the site (the CSP allows only self)', () => {
  for (const f of ['assets/site.css', 'en/en.css', 'assets/page-home.css']) {
    assert.doesNotMatch(withoutInlineSvg(read(f)), /https?:\/\/|@import/i, f);
  }
  // the exception is exactly that narrow
  assert.match(withoutInlineSvg('a{background:url("https://example.com/x.png")}'), /https?:\/\//);
  assert.match(withoutInlineSvg('@import "x.css";'), /@import/);
  assert.match(withoutInlineSvg('a{mask:url("data:image/svg+xml,x") , url(http://example.com/y.svg)}'), /https?:\/\//);
});

test('every destination has its flag, and the flags are licensed', () => {
  assert.equal(DESTINATIONS.length, COUNTRY_PAGES);
  const missing = DESTINATIONS.filter((d) => !existsSync(join(ROOT, `assets/flags/${d.iso.toLowerCase()}.svg`)));
  assert.deepEqual(missing, []);
  for (const f of readdirSync(join(ROOT, 'assets/flags')).filter((x) => x.endsWith('.svg'))) {
    const svg = read(`assets/flags/${f}`);
    assert.match(svg, /^<svg[^>]*viewBox="0 0 640 480"/, `${f} is a 4:3 SVG`);
    assert.doesNotMatch(svg, /<script|on[a-z]+=|href="(?:https?:|javascript:)/i, `${f} is inert`);
  }
  assert.match(read('assets/flags/LICENSE.txt'), /MIT/);
});

test('the logo is the brand artwork at 1x, 2x and 3x of a 44 px header', () => {
  const size = (p) => { const b = readFileSync(join(ROOT, p)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  assert.deepEqual(size('assets/brand/logo-1x.png'), [59, 44]);
  assert.deepEqual(size('assets/brand/logo-2x.png'), [117, 88]);
  assert.deepEqual(size('assets/brand/logo-3x.png'), [176, 132]);
});

test('the design system keeps the brand palette and the contrast the tests pin', () => {
  const CSS = read('assets/site.css');
  assert.match(CSS, /--grad:linear-gradient\(135deg,#8a16c7 0%,#3866d9 52%,#00c7df 100%\)/, 'the Russian landing\'s gradient');
  assert.match(CSS, /--bg:#f7f9fc;/);
  assert.match(CSS, /--accent-btn:#4267e8;/);
});

/* ------------------------------------------------------------ RU untouched */

test('the Russian site loads nothing of the English design system', () => {
  const RU = read('ru/index.html');
  assert.doesNotMatch(RU, /\/en\/(en|home)\.css|\/en\/fonts\/|\/en\/flags\/|\/en\/img\//);
});

/* ------------------------------------------------------------ the hero's Data Pass */

const ART = HOME.slice(HOME.indexOf('<div class="hero-art"'), HOME.indexOf('</section>', HOME.indexOf('<div class="hero-art"')));

test('the hero illustration is the Data Pass: decorative, the real logo, the brand\'s own facts only', () => {
  assert.match(ART, /^<div class="hero-art" aria-hidden="true">/, 'hidden from assistive technology');
  assert.match(ART, /<img class="dp-logo" src="\/assets\/magic-esim-logo-header\.png" alt="Magic eSIM"/, 'the production logo with a transparent ground, named for crawlers (seo/test-img-alt.mjs)');
  const text = ART.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  for (const s of ['eSIM', 'Data pass', 'Coverage', '190+ destinations', 'Type', 'Install by QR code']) {
    assert.ok(text.includes(s), `«${s}» is on the pass`);
  }
  // A travel pass, not a plane ticket: no invented flight data.
  const FAKE = /\b(gate|seat|flight|boarding|terminal|departure|depart|arrival|arrive|passenger|row|zone|class|time|date|from|to)\b|\d{1,2}:\d{2}/i;
  assert.doesNotMatch(text, FAKE, text);
  assert.ok(FAKE.test('Gate B12'), 'the rule can fire');
  // Only these words, nothing else creeps in.
  const allowed = new Set(['Magic', 'eSIM', 'Data', 'pass', 'Coverage', '190+', 'destinations', 'Type', 'Install', 'by', 'QR', 'code', 'DATA', 'PASS', '·']);
  const extra = text.split(' ').filter((w) => !allowed.has(w));
  assert.deepEqual(extra, []);
});

test('the old hero card is gone, with its CSS', () => {
  for (const f of ['index.html', 'assets/page-home.css', 'en/en.css']) {
    assert.doesNotMatch(read(f), /\bart-(glow|ring|card|top|logo|mark|chip|label|sub|bars|flag)\b/, f);
  }
  assert.doesNotMatch(ART, /favicon\.svg/, 'no drawn «M» mark');
});

test('home.css carries no dead rule: every class it styles is in the home', () => {
  let sel = read('assets/page-home.css').replace(/\/\*[\s\S]*?\*\//g, '');
  // Drop declaration blocks (innermost first) so only selectors and at-rules remain.
  for (let i = 0; i < 5; i += 1) sel = sel.replace(/\{[^{}]*\}/g, ' ');
  const classes = [...new Set([...sel.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]))];
  assert.ok(classes.length > 40, `found ${classes.length} classes`);
  const used = new Set([...HOME.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
  // …and the classes en/app.js gives the elements it creates (search results).
  for (const m of read('en/app.js').matchAll(/className = '([^']+)'/g)) m[1].split(/\s+/).forEach((c) => used.add(c));
  const dead = classes.filter((c) => !used.has(c));
  assert.deepEqual(dead, []);
});
