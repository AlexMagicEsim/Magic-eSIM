// Coverage claims: the machine-checkable dependencies of authored prose.
//
// WHY THIS FILE EXISTS
//
//   Authored /esim/<country>/ pages say things like «Замбию покрывает только
//   пакет на 5 ГБ», «пакет на Австралию и Новую Зеландию», «Кубу не покрывает
//   ни один тариф». Prices were already gated against the catalogue; coverage
//   was not. If a provider changes the countries of a product, the sentence goes
//   stale on the live site with every gate green. Each profile now carries
//   `coverage_claims` — explicit assertions over the cards of a page's PUBLISHED
//   blocks (seo/plan-ref.mjs: block, volume, term, family — never a provider id)
//   — and this file checks them against assets/catalog.json, the snapshot every
//   other SEO gate reads. No network, no provider code, no prices.
//
//   A synthetic world is laid out by seo/fixture-layout.mjs layoutByCoverage
//   (every visible plan on every page it covers); a mutation of the live
//   catalogue is re-laid by republish() the way the backend would show it.
//
//   Layout: (1) the RULES, on a synthetic catalogue — no live data, so a price
//   or coverage move can never make a rule test red; (2) MUTATIONS of the live
//   catalogue on the claims real pages make; (3) the CORPUS — every authored
//   page against the current snapshot; (4) PARITY of the Node visibility rules
//   with the browser code they port; (5) the refresh wiring.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import {
  evaluateProfile, checkCorpus, pageBlocks, printedCount, validateClaimShape,
  loadCatalogDoc, formatProblem, unanchoredCoverageSentences, fieldText, isWholeSentence,
} from './coverage-claims.mjs';
import { coverageCodes, isRussia, isRestricted, isGlobal, isMultiCountry, isDaily } from './catalogue-facts.mjs';
import { layoutByCoverage, republish } from './fixture-layout.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = JSON.parse(readFileSync(join(ROOT, 'assets', 'catalog.json'), 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- fixtures

let seq = 0;
const pkg = (o) => ({
  package_id: o.id || `id-${++seq}`, name: o.name || 'Pkg', country_code: o.cc || (o.cov || ['XX'])[0],
  region: (o.cov || []).join(', '), coverage_country_codes: o.cov || ['XX'],
  data_gb: o.daily ? null : (o.gb ?? 3), validity_days: o.days ?? 30, price: o.price ?? 1000,
  plan_type: o.daily ? 'DAILY' : 'FIXED_VOLUME', daily_gb: o.daily ? 1 : null,
  daily_term_mode: o.daily ? 'PER_DAY' : null, topup_available: o.topup ?? true,
});
// A tiny world: page ZA, a 5 GB Africa pack with Zambia, a 3 GB one without,
// local ZA, a hidden Global covering everything, a Zambia local.
const FIX = () => ({
  packages: [
    pkg({ id: 'af5', name: 'Africa 5GB 30Days', cov: ['ZA', 'ZM', 'BW'], gb: 5 }),
    pkg({ id: 'af3', name: 'Africa 3 GB', cov: ['ZA', 'BW', 'SZ'], gb: 3, topup: false, days: 15 }),
    pkg({ id: 'za3', name: 'South Africa 3GB', cov: ['ZA'] }),
    pkg({ id: 'gl', name: 'Global (120+ areas) 3 GB', cc: 'GL-120', cov: ['ZA', 'ZM', 'CU', 'LS'] }),
    pkg({ id: 'zm1', name: 'Zambia 1GB', cov: ['ZM'] }),
    pkg({ id: 'zad', name: 'South Africa 1GB/Day', cov: ['ZA'], daily: true }),
  ],
});
const profile = (claims, prose = {}) => ({
  status: 'published',
  lead: prose.lead ?? 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ. Кубу не покрывает ни один тариф.',
  faq: prose.faq ?? [{ q: 'Вопрос?', a: 'Лесото не покрывает ни один тариф каталога.' }],
  coverage_claims: claims,
});
const run = (claims, catalogue = FIX(), prose) =>
  evaluateProfile(profile(claims, prose), 'south-africa', layoutByCoverage(catalogue.packages));

// The cards the sentences are about — what the buyer sees, not which row we buy.
const AF5 = { block: 'regional', attrs: { data_gb: 5, validity_days: 30 }, family: 'africa' };
const AF3 = { block: 'regional', attrs: { data_gb: 3, validity_days: 15 }, family: 'africa' };
const zambiaOnly = {
  id: 'zambia-only', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }],
  scope: 'regional', basis: [AF5], must_cover: ['ZM'], only: true,
};

// ---------------------------------------------------------------- 1. RULES

test('a true claim passes, and the rule is not vacuous: the same claim on a broken catalogue fails', () => {
  assert.deepEqual(run([zambiaOnly]), []);
  const broken = FIX(); broken.packages[0].coverage_country_codes = ['ZA', 'BW']; broken.packages[0].region = 'ZA, BW';
  assert.equal(run([zambiaOnly], broken).length, 1);
});

test('must_cover: a country the text claims disappears from the product', () => {
  const c = FIX(); c.packages[0].coverage_country_codes = ['ZA', 'BW']; c.packages[0].region = 'ZA, BW';
  const [p] = run([zambiaOnly], c);
  assert.match(p.message, /ZM/); assert.match(p.message, /af5/); assert.equal(p.slug, 'south-africa');
});

test('must_not_cover / none_in_scope: a country the text says is absent appears', () => {
  const claim = { id: 'no-cuba', anchors: [{ field: 'lead', text: 'Кубу не покрывает ни один тариф.' }], scope: 'catalog', none_in_scope: ['CU'] };
  assert.deepEqual(run([claim]), [], 'the hidden Global covering CU must not count — the storefront never shows it');
  const c = FIX(); c.packages[2].coverage_country_codes = ['ZA', 'CU']; c.packages[2].region = 'ZA, CU';
  const [p] = run([claim], c);
  assert.match(p.message, /CU/); assert.match(p.message, /za3/);
});

test('the basis card disappears from the published block: a CATALOGUE problem — the sentence is left out, nothing blocks', () => {
  const c = FIX(); c.packages = c.packages.filter((p) => p.package_id !== 'af5');
  const [p] = run([zambiaOnly], c);
  assert.equal(p.kind, 'catalogue');
  assert.match(p.message, /нет карточки regional 5 ГБ \/ 30 дн\. \/africa\//);
});

test('the basis card stops being shown: zero price, a Russia region, restricted country code — gone from the page', () => {
  for (const mutate of [
    (p) => { p.price = 0; },
    (p) => { p.region += ', RU'; p.coverage_country_codes.push('RU'); },
    (p) => { p.country_code = 'UA'; },
  ]) {
    const c = FIX(); mutate(c.packages[0]);
    const problems = run([zambiaOnly], c);
    assert.ok(problems.some((x) => x.kind === 'catalogue' && /нет карточки/.test(x.message)), JSON.stringify(problems));
  }
});

test('the basis card moves to another block (volume → daily): no such card in the regional block', () => {
  const c = FIX(); Object.assign(c.packages[0], { plan_type: 'DAILY', daily_gb: 1, daily_term_mode: 'PER_DAY', data_gb: null });
  const [p] = run([zambiaOnly], c);
  assert.equal(p.kind, 'catalogue');
  assert.match(p.message, /нет карточки/);
});

test('re-issued under a new id — another provider, the same card: the claim follows the card and stays green', () => {
  const c = FIX(); c.packages[0].package_id = 'af5-other-provider';
  assert.deepEqual(run([zambiaOnly], c), []);
  c.packages[0].coverage_country_codes = ['ZA', 'BW']; c.packages[0].region = 'ZA, BW';
  const [p] = run([zambiaOnly], c);
  assert.equal(p.kind, 'content', 'the successor is checked like the card it replaced');
  assert.match(p.message, /af5-other-provider.*больше не покрывает ZM/);
});

test('only: a NEW product covering the country breaks «только» — the claim cannot pass on a look-alike', () => {
  const c = FIX(); c.packages.push(pkg({ id: 'af10', name: 'Africa 5GB 30Days', cov: ['ZA', 'ZM'] }));
  const [p] = run([zambiaOnly], c);
  assert.match(p.message, /af10/);
});

test('two identical cards in one block: the basis is the first in the published order; a twin that differs is still caught by «only»', () => {
  const two = FIX(); two.packages.push(pkg({ id: 'af5b', name: 'Africa 5GB 30Days', cov: ['ZA', 'ZM', 'BW'], gb: 5 }));
  const claim = { ...zambiaOnly, only: undefined, covers_exactly: ['ZA', 'ZM', 'BW'] };
  delete claim.only;
  assert.deepEqual(run([claim], two), []);
  two.packages = two.packages.filter((p) => p.package_id !== 'af5');
  assert.deepEqual(run([claim], two), [], 'the twin takes the slot');
  assert.equal(run([zambiaOnly], (() => { const t = FIX(); t.packages.push(pkg({ id: 'af5b', name: 'Africa 5GB 30Days', cov: ['ZA', 'ZM', 'BW'], gb: 5 })); return t; })()).length, 1,
    '«только этот пакет» is false when a second card covers Zambia');
});

test('covers_exactly and coverage_count catch a product that GAINS a country', () => {
  const claim = { id: 'exact', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', basis: [AF5], covers_exactly: ['ZA', 'ZM', 'BW'], coverage_count: 3 };
  assert.deepEqual(run([claim]), []);
  const c = FIX(); c.packages[0].coverage_country_codes.push('NA'); c.packages[0].region += ', NA';
  assert.equal(run([claim], c).length, 2);
});

test('basis_attrs: the attribute the sentence names (5 ГБ, 15 дней, без пополнения) changes on the same id', () => {
  const claim = { ...zambiaOnly, basis_attrs: { data_gb: 5, topup_available: true } };
  assert.deepEqual(run([claim]), []);
  const c = FIX(); c.packages[0].topup_available = false;
  assert.match(run([claim], c)[0].message, /topup_available/);
});

test('all_in_scope / some_in_scope / not_all_in_scope / none_together / min/max countries', () => {
  const ok = [
    { id: 'a', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', all_in_scope: ['BW'] },
    { id: 'b', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', some_in_scope: ['ZM'], not_all_in_scope: ['ZM'] },
    { id: 'c', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', none_together: ['ZM', 'SZ'] },
    { id: 'd', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'local', max_countries: 1 },
    { id: 'e', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', min_countries: 2 },
  ];
  assert.deepEqual(run(ok), []);
  const c = FIX(); c.packages[1].coverage_country_codes = ['ZA', 'ZM', 'SZ']; c.packages[1].region = 'ZA, ZM, SZ';
  const msgs = run(ok, c).map((x) => x.claim);
  assert.deepEqual(msgs.sort(), ['a', 'b', 'c']);
});

test('expect_empty, and an empty scope never satisfies all/none vacuously', () => {
  assert.deepEqual(run([{ id: 'e', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'daily', page: 'zambia', expect_empty: true }]), []);
  const vacuous = run([{ id: 'v', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'daily', page: 'zambia', none_in_scope: ['CU'] }]);
  assert.match(vacuous[0].message, /пуст/);
});

test('scope_is: the block consists of exactly these products', () => {
  const claim = { id: 's', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', basis: [AF5, AF3], scope_is: true };
  assert.deepEqual(run([claim]), []);
  const c = FIX(); c.packages.push(pkg({ id: 'eu', name: 'Europe 3 GB', cov: ['ZA', 'FR'] }));
  assert.match(run([claim], c)[0].message, /eu/);
});

test('distinct_coverage: look-alike cards must keep different country sets', () => {
  const claim = { id: 'd', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', basis: [AF5, AF3], distinct_coverage: true };
  assert.deepEqual(run([claim]), []);
  const c = FIX(); c.packages[1].coverage_country_codes = ['ZA', 'ZM', 'BW']; c.packages[1].region = 'ZA, ZM, BW';
  assert.equal(run([claim], c).length, 1);
});

test('family: a NEW member of the family is checked, a withdrawn one is not a false alarm', () => {
  const claim = { id: 'f', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', family: '^Africa', all_in_scope: ['BW'] };
  assert.deepEqual(run([claim]), []);
  const added = FIX(); added.packages.push(pkg({ id: 'af7', name: 'Africa 7 GB', cov: ['ZA', 'KE'] }));
  assert.match(run([claim], added)[0].message, /af7/);
  const gone = FIX(); gone.packages = gone.packages.filter((p) => p.package_id !== 'af3');
  assert.deepEqual(run([claim], gone), []);
  const empty = FIX(); empty.packages = empty.packages.filter((p) => !/^Africa/.test(p.name));
  assert.match(run([claim], empty)[0].message, /пуст/, 'an empty family must not vouch for «все»');
});

test('family_is_scope and family-only: «под заголовком только X», «только карточки X покрывают Y»', () => {
  const fis = { id: 'fis', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', family: '^Africa', family_is_scope: true };
  const only = { id: 'fo', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'page', family: '^Africa', must_cover: ['BW'], only: true };
  assert.deepEqual(run([fis, only]), []);
  const c = FIX(); c.packages.push(pkg({ id: 'eu', name: 'Europe 3 GB', cov: ['ZA', 'BW'] }));
  assert.deepEqual(run([fis, only], c).map((x) => x.claim).sort(), ['fis', 'fo']);
});

test('only_attrs: «только пакет на 5 ГБ» — attribute, not identity', () => {
  const claim = { id: 'oa', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', family: '^Africa', some_in_scope: ['ZM'], only_attrs: { data_gb: 5 } };
  assert.deepEqual(run([claim]), []);
  const second5 = FIX(); second5.packages.push(pkg({ id: 'af5b', name: 'Africa 5 GB', cov: ['ZA', 'ZM'], gb: 5 }));
  assert.deepEqual(run([claim], second5), [], 'a second 5 GB pack keeps the sentence true');
  const ten = FIX(); ten.packages.push(pkg({ id: 'af10', name: 'Africa 10 GB', cov: ['ZA', 'ZM'], gb: 10 }));
  assert.match(run([claim], ten)[0].message, /af10/);
});

test('where and attr_bounds: «пакеты на 3–20 ГБ», «от 500 МБ до 10 ГБ в день»; family is case-insensitive', () => {
  const w = { id: 'w', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', family: '^AFRICA', where: { data_gb_max: 4 }, all_in_scope: ['SZ'] };
  const b = { id: 'b', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', family: '^africa', attr_bounds: { data_gb: [3, 5] } };
  assert.deepEqual(run([w, b]), []);
  const c = FIX(); c.packages.push(pkg({ id: 'afbig', name: 'Africa 20 GB', cov: ['ZA', 'BW'], gb: 20 }));
  assert.deepEqual(run([w, b], c).map((x) => x.claim), ['b'], 'a 20 GB pack is outside «3–4 ГБ» but breaks «до 5 ГБ»');
  const d = FIX(); d.packages.push(pkg({ id: 'afs', name: 'AFRICA 3 GB', cov: ['ZA', 'BW'], gb: 3 }));
  assert.deepEqual(run([w], d).map((x) => x.claim), ['w'], 'case must not hide a family member');
});

test('an anchor must be a whole sentence: a fragment would let the rest of the sentence change unseen', () => {
  const frag = { ...zambiaOnly, anchors: [{ field: 'lead', text: 'покрывает только пакет на Африку на 5 ГБ' }] };
  assert.match(run([frag])[0].message, /не целое предложение/);
});

test('the anchor: a claim whose sentence left the page is orphaned, not silently kept', () => {
  const problems = run([zambiaOnly], FIX(), { lead: 'Совсем другой текст.' });
  assert.match(problems[0].message, /текст|осирот/);
});

test('anchors resolve in every prose field, h1 and nested ones included', () => {
  const p = { title: 'Т для X', h1: 'Заголовок про Замбию', lead: 'L', intro: ['I0'], why: [{ h: 'Wh', p: 'Wp' }], faq: [{ q: 'Q', a: 'A про Замбию' }] };
  for (const [field, want] of [['h1', 'Заголовок про Замбию'], ['title', 'Т для X'], ['intro[0]', 'I0'], ['why[0].h', 'Wh'], ['why[0].p', 'Wp'], ['faq[0].q', 'Q'], ['faq[0].a', 'A про Замбию']]) {
    assert.equal(fieldText(p, field), want, field);
  }
  assert.equal(fieldText(p, 'faq[3].a'), undefined);
  assert.equal(fieldText(p, 'sources'), undefined, 'only customer-facing fields can anchor a claim');
});

test('fail closed on malformed claims', () => {
  const bad = [
    { id: 'x', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional' },                         // no check at all
    { id: 'y', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'moon', all_in_scope: ['ZM'] },        // unknown scope
    { id: 'z', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', all_in_scope: ['QQ'] },    // unknown ISO
    { id: 'w', anchors: [], scope: 'regional', all_in_scope: ['ZM'] },                                       // no anchor
    { id: 'v', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', all_in_scope: ['ZM'], mystery: 1 }, // unknown key
    { id: 'u', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', only: true, basis: [AF5] }, // only without must_cover
    { id: 't', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', basis: [AF5], basis_attrs: {} }, // empty basis_attrs checks nothing
    { id: 'q', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', packages: ['af5'], must_cover: ['ZM'] }, // a provider id
    { id: 'p', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', basis: [{ block: 'regional', attrs: { data_gb: 5 } }], must_cover: ['ZM'] }, // a card without a term
    { id: 'o', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', basis: [{ ...AF5, block: 'local' }], must_cover: ['ZM'] }, // a basis outside the claim's block
    { id: 's', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', family: '(', all_in_scope: ['ZM'] }, // family does not compile
    { id: 'r', anchors: [{ field: 'lead', text: 'Замбию на этой странице покрывает только пакет на Африку на 5 ГБ.' }], scope: 'regional', only_attrs: { data_gb: 5 } }, // only_attrs without countries
  ];
  for (const claim of bad) assert.ok(validateClaimShape(claim, 'south-africa').length > 0, `${claim.id} must be rejected`);
  const dup = run([zambiaOnly, zambiaOnly]);
  assert.ok(dup.some((x) => /повтор|дубл/.test(x.message)));
});

test('fail closed on a catalogue that cannot be trusted', () => {
  assert.throws(() => loadCatalogDoc(null, { doc: { schema_version: 99, packages: [] } }), /каталог/);
  assert.throws(() => loadCatalogDoc(null, { doc: { ...clone(LIVE), packages: [] } }), /каталог/);
});

test('printedCount follows the card: daily counts raw codes, volume strips RU/UA/BY', () => {
  assert.equal(printedCount(pkg({ cov: ['ZA', 'UA', 'BW'], daily: true })), 3);
  assert.equal(printedCount(pkg({ cov: ['ZA', 'UA', 'BW'] })), 2);
});

test('the diagnostic names page, claim, quote, expected product and what the catalogue holds now', () => {
  const c = FIX(); c.packages[0].coverage_country_codes = ['ZA', 'BW']; c.packages[0].region = 'ZA, BW';
  const text = formatProblem(run([zambiaOnly], c)[0]);
  for (const part of ['/ru/esim/south-africa/', 'zambia-only', 'покрывает только пакет на Африку на 5 ГБ', 'af5', 'Africa 5GB 30Days', 'must_cover', 'ZA, BW']) {
    assert.ok(text.includes(part), `diagnostic lacks «${part}»:\n${text}`);
  }
});

// ---------------------------------------------------------------- 2. MUTATIONS of a frozen catalogue
//
// 2026-11-03. These tests prove that a claim FIRES when a catalogue move makes
// its sentence false, and stays quiet when the move is harmless. They used to
// mutate assets/catalog.json — the live snapshot the catalogue bot rewrites
// after every sync. Since the auto-import went live (2026-11-02) that snapshot
// moves every slot, and a mutation test whose premise moved («LatAm 50 GB» no
// longer on the Argentina page, «Laos 1GB/Day» gone) went red — or, worse,
// green for nothing: a claim the snapshot already breaks hides the break the
// mutation adds. The SEO refresh stopped on them four runs in a row.
//
// So they mutate WORLD: test/fixtures/seo-test-catalogue.json, a snapshot in
// which EVERY authored claim holds (pinned by the first test below). Whether the
// pages agree with TODAY's catalogue is section 3's job, on assets/catalog.json,
// and stays there. Refresh WORLD only on purpose — after a text change, when
// `node seo/build-all.mjs` leaves seo/suppressed-claims.json empty:
//   node -e 'const fs=require("fs");fs.writeFileSync("test/fixtures/seo-test-catalogue.json",JSON.stringify(JSON.parse(fs.readFileSync("assets/catalog.json","utf8")))+"\n")'
// then rebuild the cases whose premise moved, as the dated notes below did.

const WORLD = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'seo-test-catalogue.json'), 'utf8'));

const PROFILES = Object.fromEntries(readdirSync(join(ROOT, 'seo', 'content-profiles'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => [f.slice(0, -5), JSON.parse(readFileSync(join(ROOT, 'seo', 'content-profiles', f), 'utf8'))]));
// What a mutation ADDS to the page's problems — a mutation test is about what
// the change itself breaks. In WORLD the baseline is empty (pinned below), so
// this is a second safety, not a filter that can hide anything.
const keyOf = (x) => `${x.claim}|${x.kind}|${x.message}`;
const BASE = new Map();
const liveRun = (slug, packages) => {
  if (!BASE.has(slug)) BASE.set(slug, new Set(evaluateProfile(PROFILES[slug], slug, WORLD).map(keyOf)));
  return evaluateProfile(PROFILES[slug], slug, republish(WORLD, packages)).filter((x) => !BASE.get(slug).has(keyOf(x)));
};
const byName = (packages, re) => packages.filter((p) => re.test(p.name));

test('WORLD is a catalogue in which every authored claim holds — or a mutation proves nothing', () => {
  const broken = Object.keys(PROFILES).flatMap((slug) => evaluateProfile(PROFILES[slug], slug, WORLD).map(formatProblem));
  assert.ok(Object.keys(PROFILES).length >= 60, 'profiles not loaded');
  assert.deepEqual(broken, [], 'test/fixtures/seo-test-catalogue.json must hold every claim; refresh it as the note above says');
});

// 2026-12-18: was «Zambia removed from «Africa 5GB 30Days»» — the page no longer
// says anything about Zambia in the Africa packs (the cards with Zambia left the
// live catalogue). Same detector, a country the page still promises in EVERY
// Africa pack: Eswatini (claim sz-bw-all-africa).
// 2026-12-24: the Africa (23 areas) family leaves Eswatini out, so the page now
// promises Eswatini in ONE card (1 GB / 30 days) and Botswana in EVERY Africa
// pack (claim bw-all-africa). Same detector on the country still promised in all.
test('mutation: Botswana removed from «Africa 3 GB» turns South Africa red', () => {
  const c = clone(WORLD.packages);
  assert.deepEqual(liveRun('south-africa', c), [], 'baseline must be green');
  const af3 = byName(c, /^Africa 3 GB$/).find((p) => p.validity_days === 30);
  af3.coverage_country_codes = af3.coverage_country_codes.filter((x) => x !== 'BW');
  af3.region = af3.coverage_country_codes.join(', ');
  const problems = liveRun('south-africa', c);
  assert.ok(problems.length > 0 && problems.every((p) => p.slug === 'south-africa'));
  assert.ok(problems.some((p) => p.message.includes(af3.package_id)), problems.map(formatProblem).join('\n'));
});

test('mutation: New Zealand removed from «Australia and NZ» turns Australia red', () => {
  const c = clone(WORLD.packages);
  assert.deepEqual(liveRun('australia', c), []);
  for (const p of byName(c, /^Australia (and|&) (NZ|New Zealand)/)) {
    p.coverage_country_codes = p.coverage_country_codes.filter((x) => x !== 'NZ');
    p.region = p.coverage_country_codes.join(', ');
  }
  assert.ok(liveRun('australia', c).some((p) => /NZ/.test(p.message)));
});

// 2026-10-25: this was «Australia & New Zealand 500MB/Day», a daily card the
// Australia FAQ named. The assortment withdrew every AU+NZ daily card and the
// Australia page now says its dailies cover only Australia. Same premise on a
// card that still exists: the USA page names the daily «Северная Америка» на
// 5 ГБ в день (US, CA, MX) and the claim pins its id — Canada removed from it
// must be caught by that id. The Australia sentence that replaced the old one
// («Новую Зеландию посуточные тарифы не покрывают») is proved the other way.
test('mutation: Canada removed from ONE daily card the text names («Северная Америка», 5 GB/day) is caught — the text names a product, the claim pins it', () => {
  const c = clone(WORLD.packages);
  assert.deepEqual(liveRun('usa', c), [], 'baseline must be green');
  // 2026-11-01: the claim pins the CARD («Северная Америка», 5 ГБ в день), not a row — while one card of
  // that name on the Canada page still covers Canada the sentence is true, so Canada leaves every one of them.
  const cards = byName(c, /^North America 5GB\/Day$/);
  assert.ok(cards.length >= 1);
  for (const d of cards) { d.coverage_country_codes = d.coverage_country_codes.filter((x) => x !== 'CA'); d.region = d.coverage_country_codes.join(', '); }
  assert.ok(liveRun('usa', c).some((p) => p.claim === 'north-america-daily'), 'no «Северная Америка» card with Canada left on the Canada page');
  const c2 = clone(WORLD.packages);
  const [au] = byName(c2, /^Australia 500MB\/Day$/);
  au.coverage_country_codes = ['AU', 'NZ']; au.region = 'AU, NZ';
  assert.ok(liveRun('australia', c2).some((p) => /NZ/.test(p.message) && p.message.includes(au.package_id)),
    'an Australia daily that gains New Zealand falsifies «Новую Зеландию посуточные тарифы не покрывают»');
});

test('mutation: Cuba added to a visible product turns the Dominican Republic red', () => {
  const c = clone(WORLD.packages);
  assert.deepEqual(liveRun('dominican-republic', c), []);
  const [car] = byName(c, /^Caribbean/);
  car.coverage_country_codes.push('CU'); car.region += ', CU';
  assert.ok(liveRun('dominican-republic', c).some((p) => /CU/.test(p.message)));
});

test('mutation: Lesotho added anywhere visible turns South Africa red (the «no tariff» claim)', () => {
  const c = clone(WORLD.packages);
  const [x] = byName(c, /^Africa 3 GB$/);
  x.coverage_country_codes.push('LS'); x.region += ', LS';
  assert.ok(liveRun('south-africa', c).some((p) => /LS/.test(p.message)));
});

test('mutation: the product a story rests on is deleted, or its price zeroed', () => {
  for (const kill of [(c, id) => c.filter((p) => p.package_id !== id), (c, id) => c.map((p) => (p.package_id === id ? { ...p, price: 0 } : p))]) {
    // 2026-12-18: the South Africa story no longer rests on one card; Brazil's
    // «шестнадцать стран» rests on «Latin America 20 GB» (claim count-cov).
    const c0 = clone(WORLD.packages);
    const [la20] = byName(c0, /^Latin America 20 GB$/);
    assert.deepEqual(liveRun('brazil', c0), [], 'baseline must be green');
    assert.ok(liveRun('brazil', kill(c0, la20.package_id)).length > 0);
  }
});

test('mutation: Paraguay added to «LatAm 50 GB» turns Argentina red', () => {
  const c = clone(WORLD.packages);
  assert.deepEqual(liveRun('argentina', c), []);
  const [p50] = byName(c, /^LatAm 50 GB$/);
  p50.coverage_country_codes.push('PY'); p50.region += ', PY';
  assert.ok(liveRun('argentina', c).some((p) => /PY/.test(p.message)));
});

test('mutation: the backend swaps the row behind a card (new id, another provider, same card) — every page stays as it was', () => {
  const c = clone(WORLD.packages);
  const [af5] = byName(c, /^Africa 5GB 30Days$/);
  af5.package_id = '00000000-0000-4000-8000-000000000000';
  for (const slug of ['south-africa', 'kenya', 'mauritius']) green(slug, c, 'the same card from another provider');
});

// The independent review found these with the first version of the claims: a
// NEW product in a block — the commonest real catalogue event — left stale text
// green, because «все пакеты…» / «ни один…» had been pinned to the ids that
// existed on the day. Each is now a permanent test; together with the
// over-strict cases below they hold the claims to «as strong as the sentence,
// no stronger».
const newPkg = (c, templateName, over) => {
  const t = byName(c, new RegExp(`^${templateName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))[0];
  assert.ok(t, `template ${templateName}`);
  const p = { ...clone(t), package_id: `new-${Math.random().toString(16).slice(2)}`, ...over };
  p.region = p.coverage_country_codes.join(', '); c.push(p); return p;
};
const red = (slug, c, why) => assert.ok(liveRun(slug, c).length > 0, `${slug} must turn red: ${why}`);
// 2026-10-25: the cases rebuilt after the 590-plan activation also name the
// claim that must fire, so a replacement cannot pass on an unrelated claim.
const redBy = (slug, c, claimId, why) => {
  const fired = liveRun(slug, c).map((p) => p.claim);
  assert.ok(fired.includes(claimId), `${slug} must turn red on «${claimId}»: ${why} (fired: ${fired.join(', ') || 'nothing'})`);
};
const green = (slug, c, why) => assert.deepEqual(liveRun(slug, c).map(formatProblem), [], `${slug} must stay green: ${why}`);

test('review B1–B16: a NEW product that falsifies «все/ни один» is caught', () => {
  const cases = [
    ['south-africa', 'Africa 3 GB', { coverage_country_codes: ['ZA', 'ZW', 'SZ', 'BW'] }, 'Zimbabwe in a regional pack'],
    ['south-africa', 'Africa 3 GB', { coverage_country_codes: ['ZA', 'MZ', 'SZ', 'BW'] }, 'Mozambique in an Africa pack'],
    ['south-africa', 'Africa 3 GB', { coverage_country_codes: ['ZA', 'KE'] }, 'an Africa pack without Eswatini/Botswana'],
    ['kenya', 'Africa 3 GB', { coverage_country_codes: ['KE', 'UG'] }, 'an Africa pack without Tanzania'],
    // 2026-10-25: was «an Africa pack without Réunion» — the Mauritius page now
    // says Réunion is in only SOME Africa packs, so a pack without it is true
    // to the page (the inverse, every Africa pack gaining RE, is in B9/B11/B12
    // below). The new-product case is rebuilt on the page's «Самый большой
    // объём — местный»: a 20 GB regional pack with Mauritius falsifies it.
    // 2026-11-03: the page now says «Больше 20 ГБ среди объёмных тарифов страницы нет» (the auto-import brought a
    // regional 20 GB, so «the biggest is local» went); a regional pack ABOVE 20 GB is what falsifies it.
    ['mauritius', 'Africa 5GB 30Days', { name: 'Africa 25 GB', data_gb: 25, coverage_country_codes: ['MU', 'RE', 'SC'] }, 'a 25 GB regional pack — «больше 20 ГБ нет» is false', 'biggest-is-local'],
    ['seychelles', 'Africa 3 GB', { coverage_country_codes: ['SC', 'UG'] }, 'an Africa pack without Kenya/Tanzania'],
    // 2026-10-25: 'LATAM 10 GB' left the catalogue; the Argentina cases are
    // re-templated on its successor «Latin America 10 GB». «Bolivia in a volume
    // regional» is dropped: the page now says Bolivia is in SOME «Латинская
    // Америка» plans (the inverse, every one gaining BO, is in B9/B11/B12). Its
    // slot goes to the page's «пополнение отмечено» on every such pack.
    ['argentina', 'Latin America 10 GB', { name: 'Latin America 15 GB', data_gb: 15, topup_available: false }, 'a «Латинская Америка» pack without top-up', 'latam-terms-topup'],
    ['argentina', 'Latin America 10 GB', { name: 'Latin America 15 GB', data_gb: 15, coverage_country_codes: ['AR', 'BR', 'CL', 'PY'] }, 'a «Латинская Америка» pack without Uruguay', 'latam-uy-br-cl'],
    ['mongolia', 'Kazakhstan 3GB 30Days', { name: 'Central Asia 3 GB', coverage_country_codes: ['MN', 'KZ'] }, 'a regional block appears'],
    // 2026-10-25: was «a regional block appears» (an «Asia 3 GB» with BN, SG) —
    // Brunei now HAS a regional block («Brunei Plus»), and its sentence says
    // every «Brunei Plus» card lists exactly Brunei, Malaysia and Indonesia.
    ['brunei', 'Brunei Plus 3 GB', { name: 'Brunei Plus 2 GB', data_gb: 2, coverage_country_codes: ['BN', 'ID'] }, 'a «Brunei Plus» card without Malaysia', 'brunei-plus-with-malaysia'],
    // 2026-10-25: was «Aruba in a top-up pack» — the page now says Aruba and
    // the Bahamas are in only SOME Caribbean packs (the inverse is in
    // B9/B11/B12). New-product case on the page's local ladder: «5 ГБ и больше
    // — только на 30 дней».
    ['dominican-republic', 'Dominican Republic 5GB 30Days', { name: 'Dominican Republic 5GB 15Days', validity_days: 15 }, 'a 5 GB local plan on 15 days', 'local-5plus-30d'],
    // 2026-10-25: the Asia (20 areas) dailies were withdrawn; the Laos page now
    // says its dailies cover only Laos, so a new daily built on a Laos card that
    // reaches Cambodia falsifies the same «ни один» sentence.
    // 2026-11-02: «an Asia daily covering Cambodia» retired — the page now says
    // «Вьетнам и Камбоджу — не все» (Asia daily packs are on it since the
    // auto-import); the red case is «every daily covers them» below.
    ['australia', 'APAC 7 GB', { name: 'APAC 9 GB', data_gb: 9, coverage_country_codes: ['AU', 'SG'] }, 'an APAC pack without New Zealand'],
    // 2026-10-25: the «USA & Canada» dailies were withdrawn with the sentence
    // about them. The USA page's current «ни один» sentence is «Региональные
    // «Европа и США» из сетки этой страницы Канаду не покрывают».
    ['usa', 'Europe and USA 15 GB', { name: 'Europe and USA 25 GB', data_gb: 25, coverage_country_codes: [...WORLD.packages.find((p) => p.name === 'Europe and USA 15 GB').coverage_country_codes, 'CA'] }, 'a «Европа и США» card with Canada'],
    // 2026-10-25: new — the Costa Rica page says every volume «Латинская
    // Америка» covers Costa Rica with Colombia and Peru.
    ['costa-rica', 'Latin America 10 GB', { name: 'Latin America 15 GB', data_gb: 15, coverage_country_codes: ['CR', 'PA', 'NI', 'PE'] }, 'a «Латинская Америка» pack without Colombia', 'latam-cr-co-pe'],
  ];
  for (const [slug, tpl, over, why, claimId] of cases) {
    const c = clone(WORLD.packages); newPkg(c, tpl, over);
    if (claimId) redBy(slug, c, claimId, why); else red(slug, c, why);
  }
});

const addCodes = (packages, re, codes) => {
  const hit = byName(packages, re);
  assert.ok(hit.length > 0, `no package matches ${re}`);
  for (const p of hit) for (const x of codes) if (!p.coverage_country_codes.includes(x)) { p.coverage_country_codes.push(x); p.region += `, ${x}`; }
  return hit;
};

test('review B9/B11/B12: same-id changes that falsify the sentence are caught', () => {
  // 2026-10-25: B9 was «South America (6 areas)» gaining PY and BO against
  // «одни не включают Парагвай и Боливию» — that sentence was removed. The
  // Argentina page now says Bolivia is in only SOME «Латинская Америка» plans:
  // every one of them gaining BO falsifies it.
  // 2026-12-15: the sentence is now about the regional block as a whole
  // («Боливию покрывают не все региональные пакеты», claim regional-not-all-bo):
  // every regional pack of the page gaining BO falsifies it.
  let c = clone(WORLD.packages);
  addCodes(c, /^(lat(am|in america)|south america)/i, ['BO']);
  redBy('argentina', c, 'regional-not-all-bo', '«Боливию покрывают не все региональные пакеты» — every regional pack now has BO');
  // 2026-10-25: the inverses of the «only some» sentences that replaced
  // «all/none» sentences on Mauritius, the Dominican Republic and Costa Rica.
  c = clone(WORLD.packages); addCodes(c, /^Africa/i, ['RE']);
  redBy('mauritius', c, 'all', '«Реюньон есть только в части пакетов на Африку» — every Africa pack now has RE');
  // 2026-12-18: «Арубу покрывают не все пакеты на Карибы» left the Dominican page
  // (on the 09:01 catalogue the one Caribbean pack has AW). The same-id change
  // now aimed at the page: a Caribbean pack gaining Cuba falsifies «Кубу не
  // покрывает ни один региональный тариф».
  c = clone(WORLD.packages); addCodes(c, /^caribbean/i, ['CU']);
  redBy('dominican-republic', c, 'all', '«Кубу не покрывает ни один тариф» — the Caribbean packs now have CU');
  // 2026-12-18: Costa Rica no longer says «Панаму и Никарагуа — только часть»
  // (every «Latin America» pack has both on 09:01); it says at least one has
  // them — every pack losing both falsifies it.
  c = clone(WORLD.packages);
  for (const p of byName(c, /^(latam|latin america)\b/i)) { p.coverage_country_codes = p.coverage_country_codes.filter((x) => x !== 'PA' && x !== 'NI'); p.region = p.coverage_country_codes.join(', '); }
  redBy('costa-rica', c, 'latam-cr-co-pe', '«Панаму и Никарагуа сверяйте» rests on at least one pack with both — every «Латинская Америка» pack lost them');
  // 2026-10-25: new — the France page rests on «самые широкие региональные
  // тарифы … несколько десятков стран» (the «Europe and USA» family); its
  // withdrawal must not leave the sentence green.
  c = clone(WORLD.packages).filter((p) => !/^europe and usa\b/i.test(p.name));
  redBy('france', c, 'widest-regional-dozens', '«Europe and USA» withdrawn — nothing covers several dozen countries');
  // «Italy 25 GB» (IT/SM/VA) was withdrawn on 2026-10-16 and the Egypt sentence
  // re-pinned to the one multi-country 25 GB pack left: the same kind of change
  // to it must still be caught.
  c = clone(WORLD.packages); const [cjk] = byName(c, /^China Korea Japan 25 GB$/); cjk.coverage_country_codes = ['CN', 'JP', 'KR', 'EG']; cjk.region += ', EG';
  red('egypt', c, 'the China Korea Japan 25 GB pack now covers Egypt');
  c = clone(WORLD.packages); const [cjk2] = byName(c, /^China Korea Japan 25 GB$/); cjk2.coverage_country_codes = ['CN']; cjk2.region = 'CN';
  red('egypt', c, 'the China Korea Japan 25 GB pack is no longer multi-country');
  c = clone(WORLD.packages); byName(c, /^Africa 5GB 30Days$/)[0].topup_available = false;
  red('kenya', c, '«5 ГБ на 30 дней с пополнением» lost its top-up');
});

test('control review N1–N16: the second round of stale-but-green cases is caught', () => {
  const EU_USA_15 = WORLD.packages.find((p) => p.name === 'Europe and USA 15 GB').coverage_country_codes;
  assert.ok(EU_USA_15.includes('GR') && !EU_USA_15.includes('XK'), 'N4/N5 premise: Greece in, Kosovo out');
  const cases = [
    // 2026-10-25: N1 and N2 were «no Paraguay» on 'LATAM 10 GB' (withdrawn);
    // the page now says Paraguay is in only SOME plans, so a pack without it
    // is true. N1 keeps its point — the family is matched case-insensitively —
    // on the claim «Уругвай, Бразилию и Чили покрывают все»; N2 moves to the
    // page's term bound «от 7 до 30 дней».
    ['argentina', 'Latin America 10 GB', { name: 'LATIN AMERICA 15 GB', data_gb: 15, coverage_country_codes: ['AR', 'BR', 'UY'] }, 'N1: case-insensitive family, no Chile', 'latam-uy-br-cl'],
    // 2026-11-02: N2 («срок от 7 до 30 дней» — a 45-day pack) retired with its
    // sentence: the Argentina page no longer names a term range (the auto-import
    // brings 15-day LATAM packs; the range moved, the sentence did not hold).
    // 2026-10-25: N3/N4/N5/N12/N13 were built on daily families the assortment
    // withdrew (Asia (20 areas), Balkans (5+ areas), Australia & New Zealand,
    // GCC 2GB). Each is rebuilt on the family the page's sentence now rests on.
    // 2026-11-02: N3 («an Asian daily covering Cambodia») retired with «только Лаос»; see the «every daily» case.
    ['albania', 'Europe and USA 15 GB', { name: 'Europe and USA 25 GB', data_gb: 25, coverage_country_codes: [...EU_USA_15, 'XK'] }, 'N4: a «Европа и США» card with Kosovo'],
    ['montenegro', 'Europe and USA 15 GB', { name: 'Europe and USA 25 GB', data_gb: 25, coverage_country_codes: EU_USA_15.filter((x) => x !== 'GR') }, 'N5: a «Европа и США» card without Greece'],
    ['kenya', 'Africa 3 GB', { name: 'East Africa 3 GB', coverage_country_codes: ['KE', 'UG'] }, 'N8: a regional pack without Tanzania'],
    // 2026-10-25: N9 was «a 30-day pack covering Mauritius» under another name
    // — the Seychelles page no longer says Mauritius is 15-day-only, and a
    // non-«Africa» name reaches no claim there. Rebuilt on the page's «Сейшелы
    // и Танзанию покрывают все пакеты на Африку», with an upper-case name so
    // the case-insensitive family is proved on this page too.
    ['seychelles', 'Africa 3 GB', { name: 'AFRICA 7 GB', data_gb: 7, validity_days: 30, coverage_country_codes: ['SC', 'MU', 'KE'] }, 'N9: an Africa pack without Tanzania', 'all-2'],
    // 2026-10-25: N12 was «на 15 и 18 ГБ» (attr_bounds) — the Bosnia sentence
    // no longer names a volume (the family is 1–30 GB now), so a 25 GB card is
    // true to it (pinned green below). The sentence now says «вместе с большей
    // частью Европы и США» (min_countries 30): a card on eight countries breaks it.
    ['bosnia-and-herzegovina', 'Europe and USA 15 GB', { name: 'Europe and USA 25 GB', data_gb: 25, coverage_country_codes: ['HR', 'ME', 'RS', 'US', 'DE', 'FR', 'IT', 'ES'] }, 'N12: «большей частью Европы» — a card on eight countries', 'intro-europe-usa'],
    // N13: daily_gb kept at 5 so only the seventh country (Oman) can turn it red.
    ['bahrain', 'Gulf Region 5GB/Day', { name: 'GCC 5GB/Day', daily_gb: 5, coverage_country_codes: ['AE', 'BH', 'KW', 'OM', 'QA', 'SA', 'IQ'] }, 'N13: a seven-country Gulf card'],
    // 2026-10-25: N16 was «Aruba in a top-up pack of another name» — the page
    // now says Aruba is in only some packs. Kept: a regional pack of ANOTHER
    // name is still caught, now by «Пакеты на Карибы … Кубу не покрывает ни один».
    ['dominican-republic', 'Caribbean 5 GB', { name: 'Antilles 5 GB', coverage_country_codes: ['DO', 'CU'] }, 'N16: Cuba in a regional pack of another name', 'all'],
  ];
  for (const [slug, tpl, over, why, claimId] of cases) {
    const c = clone(WORLD.packages); newPkg(c, tpl, over);
    if (claimId) redBy(slug, c, claimId, why); else red(slug, c, why);
  }
  {
    // Laos (2026-11-02): «Вьетнам и Камбоджу — не все [посуточные]» — an Asia daily is harmless, every daily covering them is red.
    const g = clone(WORLD.packages); newPkg(g, 'Laos 1GB/Day', { name: 'Asia (21 areas) 1GB/Day', coverage_country_codes: ['LA', 'VN', 'TH', 'KH'] });
    green('laos', g, 'one more Asia daily covering Vietnam and Cambodia — still «не все»');
    const r = clone(WORLD.packages); byName(r, /^Laos .*\/Day/i).forEach((p) => { p.coverage_country_codes = [...new Set([...p.coverage_country_codes, 'VN', 'KH'])]; });
    redBy('laos', r, 'daily-laos-only', 'every daily covers Vietnam and Cambodia — «не все» is false');
  }
  const c = clone(WORLD.packages); byName(c, /^Africa 10 GB$/).forEach((p) => { p.topup_available = false; });
  red('south-africa', c, 'N6: «у всех отмечено пополнение»');
});

test('control review over-strict: withdrawing one family member freezes nothing', () => {
  for (const [name, slugs] of [
    // 2026-10-25: was 'Balkans (5+ areas) 2GB/Day' — withdrawn by the
    // assortment, which left this case passing on a filter that removed
    // nothing. The pages now rest on «Europe and USA». 2026-10-25:
    // bosnia-and-herzegovina was left out because its sentence named «на 15 и
    // 18 ГБ»; after the activation it names no volume (the family runs 1–30 GB,
    // attr_bounds dropped), so withdrawing one card must keep it green too.
    ['Europe and USA 15 GB', ['albania', 'montenegro', 'serbia', 'bosnia-and-herzegovina']],
    ['Australia and NZ 5 GB', ['australia']],
    ['Central Asia (4 areas) 5GB/Day', ['kazakhstan', 'tajikistan']],
  ]) {
    const c = clone(WORLD.packages).filter((p) => p.name !== name);
    assert.ok(c.length < WORLD.packages.length, `${name} must exist, or withdrawing it proves nothing`);
    for (const slug of slugs) green(slug, c, `${name} withdrawn`);
  }
});

const flipText = (t) => t.replace('не покрывает', 'тоже покрывает').replace('Камбоджу он не покрывает', 'Камбоджу он покрывает')
  .replace('покрывают только Лаос', 'покрывают Лаос и Камбоджу').replace('Не все посуточные', 'Все посуточные');
test('review M3: a prose edit that inverts a sentence orphans its claim', () => {
  const p = clone(PROFILES.laos);
  const claim = p.coverage_claims.find((c) => c.not_all_in_scope && c.not_all_in_scope.includes('KH'));
  // the first anchored sentence the flip below actually inverts (2026-11-02: the claim's first anchor is a heading)
  const a = claim.anchors.find((x) => flipText(x.text) !== x.text) || claim.anchors[0];
  const field = a.field.match(/^([a-z_]+)(?:\[(\d+)\])?(?:\.([a-z]+))?$/);
  // 2026-11-02: the Laos claim with KH is now «Не все посуточные … покрывают
  // Вьетнам и Камбоджу» (not_all_in_scope); its inversion is «Все посуточные».
  const flip = flipText;
  assert.notEqual(flip(a.text), a.text, 'the flip must actually invert the anchored sentence');
  if (field[2] !== undefined && field[3]) p[field[1]][Number(field[2])][field[3]] = flip(p[field[1]][Number(field[2])][field[3]]);
  else if (field[2] !== undefined) p[field[1]][Number(field[2])] = flip(p[field[1]][Number(field[2])]);
  else p[field[1]] = flip(p[field[1]]);
  const before = new Set(evaluateProfile(PROFILES.laos, 'laos', WORLD).map(keyOf));
  assert.ok(evaluateProfile(p, 'laos', WORLD).some((x) => x.kind === 'authoring' && !before.has(keyOf(x))), 'the inverted sentence orphans its claim');
});

test('review over-strict: harmless catalogue moves keep the corpus green', () => {
  // 2026-10-25: was «one Gulf daily card withdrawn» — but the assortment left
  // «Gulf Region 5GB/Day» the ONLY Gulf card, so withdrawing it empties the
  // block every Gulf sentence rests on, and red is the right answer (pinned
  // below). The over-strict case is rebuilt on the harmless move that remains:
  // a second Gulf card with the same six countries and 5 GB a day.
  let c = clone(WORLD.packages);
  newPkg(c, 'Gulf Region 5GB/Day', {});
  green('bahrain', c, 'a second Gulf daily card, same six countries, 5 GB a day — every sentence still holds');
  c = clone(WORLD.packages).filter((p) => p.name !== 'Gulf Region 5GB/Day');
  red('bahrain', c, 'the only Gulf daily card withdrawn — «все они включают Саудовскую Аравию» has nothing to stand on');
  c = clone(WORLD.packages); newPkg(c, 'Africa 3 GB', { coverage_country_codes: ['MA', 'ZA', 'SZ', 'BW', 'TZ', 'KE', 'RE', 'SC'] });
  green('morocco', c, 'a new Africa pack under «Региональные тарифы» is still African');
  // 2026-12-18: the page no longer says which Africa packs carry Zambia (it
  // sends the reader to the Zambia page), so Zambia in or out of a pack is
  // harmless; Zimbabwe in a regional pack falsifies «Зимбабве не покрывает ни
  // один региональный пакет»: red. (Was «Замбию — только некоторые», 2026-11-02.)
  c = clone(WORLD.packages); newPkg(c, 'Africa 5GB 30Days', { coverage_country_codes: ['ZA', 'ZM', 'SZ', 'BW'] });
  green('south-africa', c, 'a four-country Africa pack with Zambia — the page says nothing about Zambia in a pack');
  c = clone(WORLD.packages); byName(c, /^Africa/i).forEach((p) => { if (!p.coverage_country_codes.includes('ZM')) p.coverage_country_codes = [...p.coverage_country_codes, 'ZM']; });
  green('south-africa', c, 'every Africa pack covers Zambia — still nothing on the page says otherwise');
  c = clone(WORLD.packages); newPkg(c, 'Africa 5GB 30Days', { coverage_country_codes: ['ZA', 'ZW', 'SZ', 'BW'] });
  redBy('south-africa', c, 'all-2', 'a regional pack with Zimbabwe — «Зимбабве не покрывает ни один региональный пакет» is false');
  // The harmless move for the new sentence: another Africa pack WITHOUT Zambia,
  // on the coverage of the 23-country «Africa 3 GB» (30 days, top-up) — Eswatini
  // and Botswana in, 7 GB within «от 1 до 10 ГБ», top-up marked.
  const af3x30 = WORLD.packages.find((p) => p.name === 'Africa 3 GB' && p.validity_days === 30);
  assert.ok(af3x30 && !af3x30.coverage_country_codes.includes('ZM'), 'premise: the 30-day «Africa 3 GB» has no Zambia');
  c = clone(WORLD.packages);
  newPkg(c, 'Africa 3 GB', { name: 'Africa 7 GB', data_gb: 7, validity_days: 30, topup_available: true, coverage_country_codes: [...af3x30.coverage_country_codes] });
  green('south-africa', c, 'a new Africa pack without Zambia — every sentence still holds');
  // 2026-11-03: what the auto-import did to Mauritius — a regional 20 GB beside the local 20 GB — keeps «больше 20 ГБ нет» true.
  c = clone(WORLD.packages); newPkg(c, 'Africa 5GB 30Days', { name: 'Africa 20 GB', data_gb: 20, coverage_country_codes: ['MU', 'RE', 'SC'] });
  green('mauritius', c, 'a regional 20 GB pack — nothing above 20 GB, every sentence still holds');
  // 2026-10-25: the Bosnia sentence names no volume any more; a second card of
  // the same coverage at another size must not turn it red.
  c = clone(WORLD.packages); newPkg(c, 'Europe and USA 15 GB', { name: 'Europe and USA 40 GB', data_gb: 40 });
  green('bosnia-and-herzegovina', c, 'a «Europe and USA» card of the same coverage at another volume');
});

// ---------------------------------------------------------------- 3. CORPUS

test('every authored page agrees with the current catalogue on coverage; a sentence about a card that is gone is left out of its page', () => {
  const { problems, stats } = checkCorpus();
  assert.ok(stats.claims >= 150, `only ${stats.claims} claims — corpus not loaded?`);
  assert.deepEqual(problems.filter((x) => x.kind === 'authoring').map(formatProblem), []);
  const recorded = JSON.parse(readFileSync(join(ROOT, 'seo', 'suppressed-claims.json'), 'utf8')).entries
    .filter((x) => x.source === 'coverage_claims').map((x) => `${x.slug}/${x.id}`);
  for (const x of problems.filter((y) => y.kind !== 'authoring')) {
    assert.ok(recorded.includes(`${x.slug}/${x.claim}`), `${x.slug}/${x.claim} is not in seo/suppressed-claims.json — the page would print it`);
  }
});

test('no coverage sentence ships without a claim or an explicit waiver', () => {
  const missing = [];
  for (const [slug, p] of Object.entries(PROFILES)) {
    for (const s of unanchoredCoverageSentences(p)) missing.push(`${slug} ${s.field}: «${s.sentence}»`);
  }
  assert.deepEqual(missing, []);
});

test('every waiver still points at a sentence on its page, and says why', () => {
  const stale = [];
  for (const [slug, p] of Object.entries(PROFILES)) {
    for (const w of p.coverage_claims_waived || []) {
      const t = fieldText(p, w.field);
      if (!t || !isWholeSentence(t, w.text)) stale.push(`${slug} ${w.field}: «${w.text}» — не целое предложение поля или его больше нет`);
      if (!w.reason || String(w.reason).length < 10) stale.push(`${slug} ${w.field}: нет причины`);
    }
  }
  assert.deepEqual(stale, []);
});

// ---------------------------------------------------------------- 4. PARITY with the browser

function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `function ${name} not found`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced ${name}`);
}

test('the Node visibility and block rules are the browser rules, on every live package', () => {
  const src = readFileSync(join(ROOT, 'assets', 'country-tariffs.js'), 'utf8');
  const restricted = src.match(/const RESTRICTED_COUNTRY_CODES=\[[^\]]*\];/)[0];
  const uncounted = src.match(/var UNCOUNTED_CODES = \[[^\]]*\];/)[0];
  // Which plans a page shows (restricted, worldwide) is the BACKEND's rule since 2026-10-25 — the browser only draws
  // its layout. The browser keeps the coverage reading its cards print; the backend's visibility rule is compared
  // through its fixture port (test/helpers/assortment-layout.cjs).
  const fns = ['packageCoverageCodes', 'countryCountOf', 'isMultiCountryPackage']
    .map((n) => extractFunction(src, n)).join('\n');
  const B = vm.runInNewContext(`${restricted}\n${uncounted}\n${fns}\n({packageCoverageCodes,isMultiCountryPackage})`);
  const BACKEND = createRequire(import.meta.url)(join(ROOT, 'test', 'helpers', 'assortment-layout.cjs'));
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(readFileSync(join(ROOT, 'assets', 'daily-plan-copy.js'), 'utf8'), sandbox);
  const daily = sandbox.module.exports;
  assert.equal(typeof daily.isDaily, 'function', 'daily-plan-copy.js must export isDaily');
  const off = [];
  const edges = [
    pkg({ cov: ['UA'], cc: 'UA', name: 'Ukraine 3 GB' }), pkg({ cov: ['RU', 'KZ'], name: 'Russia & Kazakhstan' }),
    pkg({ cov: ['BY'], cc: 'BY' }), pkg({ cov: ['ZA'], name: 'Global (120+ areas)' }), pkg({ cov: ['ZA'], cc: 'GL-120' }),
    pkg({ cov: ['TH'], name: 'Thailand Unlimited 7 Days' }), pkg({ cov: [], cc: 'DE', name: 'Germany' }),
    { ...pkg({ cov: ['FR'] }), region: 'FR, RU' }, { ...pkg({ cov: ['US'] }), coverage_country_codes: 'US' },
  ];
  assert.ok(edges.some((p) => isRestricted(p)) && edges.some((p) => isRussia(p)) && edges.some((p) => isGlobal(p)), 'edge fixtures must exercise every filter');
  for (const p of [...LIVE.packages, ...edges]) {
    if (JSON.stringify(B.packageCoverageCodes(p)) !== JSON.stringify(coverageCodes(p))) off.push(`coverage ${p.package_id}`);
    // KNOWN DIFFERENCE (2026-10-25, for the SEO follow-up): the Node layer's isRussia also hides a plan whose `region`
    // lists RU («Best World», «Half Global»); the backend — like the English site always did — does not. The pages now
    // show the backend's choice; the generated facts still use the Node rule until the owner decides.
    if (BACKEND.restricted(p) !== isRestricted(p)) off.push(`restricted ${p.package_id}`);
    if (BACKEND.worldwide(p) !== isGlobal(p)) off.push(`global ${p.package_id}`);
    if (B.isMultiCountryPackage(p) !== isMultiCountry(p)) off.push(`multi ${p.package_id}`);
    if (daily.isDaily(p) !== isDaily(p)) off.push(`daily ${p.package_id}`);
  }
  assert.deepEqual(off.slice(0, 10), [], `${off.length} packages disagree`);
});

// 2026-12-18: the named card «Africa 5GB 30Days» left the live catalogue and this
// test stopped the SEO refresh, though pageBlocks itself was right. A card's
// presence is the day's assortment — a WORLD fact (CLAUDE.md: «a test whose
// threshold measures the day's assortment is a WORLD test»). The named-card check
// runs on WORLD; on the live catalogue the test checks what the split guarantees
// for EVERY card, whichever cards the providers sell today.
test('pageBlocks splits a page exactly like the storefront does: every visible package in exactly one block', () => {
  const { daily, regional, local } = pageBlocks(WORLD.packages, 'ZA');
  const ids = [...daily, ...regional, ...local].map((p) => p.package_id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(regional.some((p) => p.name === 'Africa 5GB 30Days'));
  assert.ok(![...daily, ...regional, ...local].some((p) => isGlobal(p) || isRussia(p)));
});

test('pageBlocks on the live catalogue: each card in one block, every card covers the page, none global or Russian', () => {
  const { daily, regional, local } = pageBlocks(LIVE.packages, 'ZA');
  const all = [...daily, ...regional, ...local];
  const ids = all.map((p) => p.package_id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(all.length > 0, 'the South Africa page sells something');
  assert.ok(all.every((p) => coverageCodes(p).includes('ZA')), 'every card covers ZA');
  assert.ok(regional.every((p) => isMultiCountry(p)), 'every regional card is multi-country');
  assert.ok(local.every((p) => !isMultiCountry(p)), 'no local card is multi-country');
  assert.ok(!all.some((p) => isGlobal(p) || isRussia(p)));
});

// ---------------------------------------------------------------- 5. WIRING

test('the catalogue refresh runs the guard BEFORE it commits, and says why it stopped', () => {
  const wf = readFileSync(join(ROOT, '.github', 'workflows', 'refresh-catalog-cache.yml'), 'utf8');
  const guard = wf.indexOf('node seo/coverage-claims.mjs --check');
  const commit = wf.indexOf('git commit');
  assert.ok(guard > 0, 'refresh-catalog-cache.yml must run the coverage guard');
  assert.ok(guard < commit, 'the guard must run before the commit, or a stale fact is already published');
  const step = wf.slice(wf.lastIndexOf('- name:', guard), wf.indexOf('- name:', guard));
  assert.doesNotMatch(step, /continue-on-error|\|\|\s*true|^\s*if:/m, 'the guard step must not be bypassable');
  const commitStep = wf.slice(wf.lastIndexOf('- name:', commit), commit);
  assert.doesNotMatch(commitStep, /^\s*if:\s*always\(\)/m, 'the commit step must not run after a failed guard');
});

test('a coverage-only catalogue move still produces a generated-file diff, so the refresh gates run', async () => {
  // seo-refresh-pr.yml runs `npm test` only when a generated file changed. The
  // fact sheet carries the snapshot's generated_at as fetched_at, and the
  // snapshot moves generated_at on every content change — so any coverage move,
  // even one that leaves every count equal, is a diff. Built here from the
  // working-tree catalogue, not read from the committed sheet (main's sheet
  // lags the bot's catalogue until a person merges the refresh PR).
  const { buildFactSheets } = await import('./fact-sheet.mjs');
  const built = await buildFactSheets();
  assert.equal(built.fetched_at, LIVE.generated_at);
});
