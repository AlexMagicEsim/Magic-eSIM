// Japan's intro[0] says what the «Сеть» row of the cards shows (since 2026-12-04 without naming a generation). It used to
// say «у части 3G/4G, у части 3G/4G/5G» about JAPANESE tariffs — but no card
// covering only Japan prints 3G/4G: that value sits on a few multi-country
// daily packages. The §28 class again — a real value attributed to the wrong
// set of cards. This test recomputes the row the way the browser prints it
// (the real mapper block from assets/country-tariffs.js) over the packages
// the Japan page shows, and checks every part of the sentence against it.
// «Только для Японии» is decided by the coverage codes — what the card prints
// as «Покрытие: Япония» — not by isMultiCountry(), which also reads the name
// and counts «Japan Unlimited N Days» as regional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalogueDoc, shownBlocks, coverageCodes, countryFacts, isDaily } from './catalogue-facts.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BLOCK_RE = /\/\* --- TARIFF DISPLAY MAPPERS[\s\S]*?END TARIFF DISPLAY MAPPERS -+ \*\//;
const { tariffNetworkLabel } = new Function(
  `${readFileSync(join(ROOT, 'assets/country-tariffs.js'), 'utf8').match(BLOCK_RE)[0]}\nreturn { tariffNetworkLabel };`)();

const SENTENCE = 'В строке «Сеть» карточки указаны поколения связи, которые поставщик заявил для тарифа, — сверьте их с тем, что поддерживает ваш телефон.';

// The cards the Japan page shows — the published layout (seo/catalogue-facts.mjs shownBlocks).
const catalogue = loadCatalogueDoc();
const shownJp = shownBlocks(catalogue, 'JP');
const shown = [...shownJp.local, ...shownJp.regional, ...shownJp.daily];
const onlyJapan = (p) => { const c = new Set(coverageCodes(p)); return c.size === 1 && c.has('JP'); };
const label = (p) => tariffNetworkLabel(p);
const parts = (p) => label(p).split('/').filter(Boolean);

test('the set checked here is the set the Japan page shows', () => {
  const f = countryFacts(catalogue, 'JP');
  assert.equal(shown.length, f.local_count + f.regional_count + f.daily_count);
  assert.ok(shown.length > 0);
});

test('Japan intro[0] carries the sentence this test checks — and not the old misattribution', () => {
  const p = JSON.parse(readFileSync(join(ROOT, 'seo/content-profiles/japan.json'), 'utf8'));
  assert.ok(p.intro[0].includes(SENTENCE), 'if the sentence is rewritten, rewrite this test with it');
  const html = readFileSync(join(ROOT, 'ru/esim/japan/index.html'), 'utf8');
  assert.ok(!/у части 3G\/4G, у части 3G\/4G\/5G/.test(JSON.stringify(p) + html));
});

// 2026-12-04: the 09:00 catalogue rewrote the provider's network field — every Japan-only card went from
// «3G/4G/5G» to «5G» or «4G/5G» — and «у всех тарифов только для Японии в ней есть 4G» became false overnight.
// The sentence no longer names a generation (the provider's labels move; the card prints the live one). What it
// still claims is that the row is there: pinned on every card the Japan page shows, and the sentence may not name
// a generation again.
test('«В строке «Сеть» карточки указаны поколения связи» — every card the Japan page shows prints the row', () => {
  assert.deepEqual(shown.filter((p) => parts(p).length === 0).map((p) => p.name), []);
});

test('the Japan sentence names no generation — the provider moves them', () => {
  assert.equal(/\b[2-5]G\b/.test(SENTENCE), false);
  const p = JSON.parse(readFileSync(join(ROOT, 'seo/content-profiles/japan.json'), 'utf8'));
  assert.equal(/\b[2-5]G\b/.test(p.intro[0]), false);
});

// 2026-10-25 (590 new plans): the clause «а вариант 3G/4G без 5G встречается только у посуточных пакетов на несколько
// стран в блоке «Трафик на каждый день»» became false in the checker's view (a regional «Asia (12 areas) 1GB 7Days»
// prints 3G/4G) and was removed from intro[0]; its two tests went with it. The sentence now claims only the two
// properties pinned above.
test('the removed clause about 3G/4G stays out of the copy', () => {
  const p = JSON.parse(readFileSync(join(ROOT, 'seo/content-profiles/japan.json'), 'utf8'));
  assert.equal(p.intro[0].includes('3G/4G без 5G'), false);
});
