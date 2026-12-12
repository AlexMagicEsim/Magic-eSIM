/* Every image of every PUBLISHED page has an alt, and an empty one only where it is truly decorative (Bing Webmaster
 * Tools, 2026-12-12: five images of the home's Data Pass reported without alternative text).
 *
 * Rules, on the Pages artifact (what the site serves):
 *  - every <img> carries an alt attribute;
 *  - alt="" only where the same words stand next to the image: a flag inside a link that names its country, a flag
 *    beside the country heading or checkout summary (`flag`, `cp-flag`, `co-flag`), or the Metrika counter pixel;
 *  - the home's Data Pass names its logo (Magic eSIM) and each example flag's country in the page's language. */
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

const DECORATIVE_CLASSES = ['flag', 'cp-flag', 'co-flag'];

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
    const cls = ((tag.match(/\sclass="([^"]*)"/) || [])[1] || '').split(/\s+/);
    if (src.startsWith('https://mc.yandex.ru/watch/')) continue;
    if (cls.some((c) => DECORATIVE_CLASSES.includes(c))) continue;
    problems.push(`empty alt outside a link: ${tag.slice(0, 120)}`);
  }
  return problems;
}

test('negative control: the rule reports a missing alt and an empty alt with no words beside it', () => {
  assert.equal(altProblems('<img src="/a.png">').length, 1);
  assert.equal(altProblems('<div><img src="/assets/flags/jp.svg" alt=""></div>').length, 1);
  assert.deepEqual(altProblems('<a href="/x/"><img class="flag" src="/f.svg" alt="">Japan</a>'), []);
  assert.deepEqual(altProblems('<img class="cp-flag" src="/f.svg" alt=""><h1>eSIM for Japan</h1>'), []);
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
