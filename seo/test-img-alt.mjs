/* Every image of every PUBLISHED page has an alt, and an empty one only where it is truly decorative (Bing Webmaster
 * Tools, 2026-12-12: five images of the home's Data Pass reported without alternative text; then the full scan: 199 country
 * pages, each with two flags outside any link — the hero flag beside the H1 and the checkout summary's flag).
 *
 * Rules, on the Pages artifact (what the site serves):
 *  - every <img> carries an alt attribute;
 *  - alt="" only inside a link whose own text names the image (a flag in a destination list) or on the Metrika counter
 *    pixel — Bing reports every other empty alt, and the region pages' 50-odd linked flags it did NOT report prove the
 *    line it draws;
 *  - the home's Data Pass names its logo (Magic eSIM) and each example flag's country in the page's language;
 *  - every country page, in every language built, names its country on both flags (hero + checkout summary), in the
 *    page's language — the flag is the page's one picture of the destination. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildArtifact } from '../scripts/build-pages-artifact.mjs';
import { countryName } from './country-names-i18n.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = mkdtempSync(join(tmpdir(), 'img-alt-'));
const OUT = join(TMP, 'site');
buildArtifact(ROOT, OUT);
test.after(() => rmSync(TMP, { recursive: true, force: true }));

function htmlFiles(dir, rel = '') {
  const out = [];
  for (const n of readdirSync(join(dir, rel))) {
    const r = rel ? `${rel}/${n}` : n;
    if (statSync(join(dir, r)).isDirectory()) out.push(...htmlFiles(dir, r));
    else if (r.endsWith('.html')) out.push(r);
  }
  return out;
}

/** The images of a page that break the rules, as short descriptions. */
function altProblems(html) {
  const problems = [];
  // images inside a link whose text names them are decorative; take the links out first
  const linked = [];
  const rest = html.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/g, (m, inner) => {
    const text = inner.replace(/<[^>]+>/g, '').trim();
    if (text) { linked.push(m); return ''; }
    return m;
  });
  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    if (!/\salt\s*=/.test(m[0])) problems.push(`no alt: ${m[0].slice(0, 120)}`);
  }
  for (const m of rest.matchAll(/<img\b[^>]*>/g)) {
    const tag = m[0];
    if (!/\salt=""/.test(tag)) continue;
    const src = (tag.match(/\ssrc="([^"]*)"/) || [])[1] || '';
    if (src.startsWith('https://mc.yandex.ru/watch/')) continue;
    problems.push(`empty alt outside a link: ${tag.slice(0, 120)}`);
  }
  return problems;
}

test('negative control: the rule reports a missing alt and an empty alt with no words beside it', () => {
  assert.equal(altProblems('<img src="/a.png">').length, 1);
  assert.equal(altProblems('<div><img src="/assets/flags/jp.svg" alt=""></div>').length, 1);
  assert.deepEqual(altProblems('<a href="/x/"><img class="flag" src="/f.svg" alt="">Japan</a>'), []);
  // what Bing reported on 199 country pages: the hero flag and the checkout summary's flag, outside any link
  assert.equal(altProblems('<img class="cp-flag" src="/f.svg" alt=""><h1>eSIM for Japan</h1>').length, 1);
  assert.equal(altProblems('<div class="co-sum-head"><img class="co-flag" src="/f.svg" alt=""><span>eSIM for Japan</span></div>').length, 1);
  assert.equal(altProblems('<a href="/x/"><img class="flag" src="/f.svg" alt=""></a>').length, 1, 'a link with no text names nothing');
  assert.deepEqual(altProblems('<img src="/logo.png" alt="Magic eSIM">'), []);
});

test('every image of every published page has an alt; an empty one only where it is decorative', () => {
  const pages = htmlFiles(OUT);
  assert.ok(pages.length > 100, `published pages: ${pages.length}`);
  const bad = [];
  for (const p of pages) for (const why of altProblems(readFileSync(join(OUT, p), 'utf8'))) bad.push(`${p}: ${why}`);
  assert.deepEqual(bad, []);
});

test('the home\'s Data Pass names its logo and its example flags in the page\'s language', () => {
  for (const [file, lang] of [['index.html', 'en'], ['es/index.html', 'es'], ['de/index.html', 'de'], ['fr/index.html', 'fr'],
    ['zh/index.html', 'zh-Hans'], ['ko/index.html', 'ko']]) {
    const html = readFileSync(join(ROOT, file), 'utf8');
    assert.match(html, /<img class="dp-logo" src="\/assets\/magic-esim-logo-header\.png" alt="Magic eSIM"/, file);
    const flags = html.match(/<div class="dp-flags">([\s\S]*?)<\/div>/)[1];
    const alts = [...flags.matchAll(/<img src="\/assets\/flags\/([a-z]{2})\.svg" alt="([^"]+)">/g)];
    assert.equal(alts.length, 4, file);
    for (const [, iso, alt] of alts) assert.equal(alt, countryName(iso.toUpperCase(), lang), `${file} ${iso}`);
  }
});

test('every country page names its country on both flags, in the page\'s language, in every language built', () => {
  const langs = [['destinations', 'en'], ['es/esim', 'es'], ['de/esim', 'de'], ['fr/esim', 'fr'], ['zh/esim', 'zh-Hans'], ['ko/esim', 'ko']];
  const slugs = readdirSync(join(ROOT, 'destinations')).filter((n) => statSync(join(ROOT, 'destinations', n)).isDirectory());
  let pages = 0;
  for (const [dir, lang] of langs) {
    for (const slug of slugs) {
      const file = join(dir, slug, 'index.html');
      let html;
      try { html = readFileSync(join(ROOT, file), 'utf8'); } catch { continue; }
      const iso = (html.match(/<body data-iso="([A-Z]{2})"/) || [])[1];
      if (!iso) continue; // a region page: its flags sit inside the links that name them
      pages++;
      const name = countryName(iso, lang).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      for (const cls of ['cp-flag', 'co-flag']) {
        const tags = html.match(new RegExp(`<img class="${cls}" [^>]*>`, 'g')) || [];
        assert.equal(tags.length, 1, `${file} ${cls}`);
        assert.ok(tags[0].includes(` src="/assets/flags/${iso.toLowerCase()}.svg" `), `${file} ${cls} src`);
        assert.ok(tags[0].includes(` alt="${name}" `), `${file} ${cls}: ${tags[0]}`);
      }
    }
  }
  assert.ok(pages >= 6 * 190, `country pages checked: ${pages}`);
});
