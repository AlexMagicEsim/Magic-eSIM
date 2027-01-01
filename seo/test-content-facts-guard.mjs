/* A new USD plan-facts snapshot is never published over an authored sentence it contradicts (2026-10-27).
 *
 * «Refresh static catalog cache» writes seo/global-plan-facts.json and pushes it to main with GITHUB_TOKEN — no CI runs
 * on that push. Authored country texts pin their plan-block sentences to the snapshot (`plan_claims`), and the page
 * build throws on a contradiction. These tests hold that scripts/update-global-plan-facts.mjs:
 *   1. checks every authored text against the NEW snapshot before writing it (seo/content-facts-guard.mjs);
 *   2. on a contradiction HOLDS that country at its previous entry (`held`, no churn), publishes the rest, exits 0,
 *      warns, and writes a report naming the file, the sentence, the claim, what moved and how long the hold lasts —
 *      again on every run while the conflict lasts; the SEO refresh PR body names the held countries;
 *   2b. never exits non-zero on the way (malformed previous entries, odd validator output, a guard that throws);
 *   3. writes a snapshot that contradicts nothing exactly as before;
 *   4. finds a content validator per language (not only English);
 * and that the workflow still commits the Russian catalogue whatever the facts step decides.
 *
 * Run: node --test seo/test-content-facts-guard.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { buildFacts, runUpdate, runCheck, validateFacts } from '../scripts/update-global-plan-facts.mjs';
import { contentValidators, checkFactsAgainstContent, factsDiff, conflictReport, missingRequired } from './content-facts-guard.mjs';
import { classify, renderMarkdown } from './refresh-summary.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
/* The committed snapshot is the fixture's base — WITHOUT its `held` list. The bot commits `held` whenever a live fact
 * contradicts an authored sentence (first time 2026-11-18: TH, Sri Lanka); carried into the sandbox it would keep that
 * date and fail every hold test below, turning the guard's designed «hold and publish the rest» into a red SEO refresh. */
const COMMITTED = JSON.parse(read('seo/global-plan-facts.json'));
const FACTS = (() => { const f = JSON.parse(JSON.stringify(COMMITTED)); delete f.held; return f; })();
const clone = (x) => JSON.parse(JSON.stringify(x));

/* A USD catalogue answer whose derived facts are exactly `facts` (buildFacts(answerFrom(f)).countries == f.countries). */
function answerFrom(facts) {
  const data = [];
  const countries = {};
  let n = 0;
  const id = () => `p${(n += 1)}`;
  for (const [iso, f] of Object.entries(facts.countries)) {
    const layout = { local: [], regional: [], daily: [] };
    for (const gb of f.local.gb) { const i = id(); data.push({ package_id: i, data_gb: gb, validity_days: f.local.days[0], coverage_country_codes: [iso] }); layout.local.push(i); }
    for (const d of f.local.days) { const i = id(); data.push({ package_id: i, data_gb: f.local.gb[0], validity_days: d, coverage_country_codes: [iso] }); layout.local.push(i); }
    // regional package j covers the first N-j codes, so the code ranked k is counted N-k times: the ranking is kept
    const N = f.also.length;
    for (let j = 0; j < N; j += 1) { const i = id(); data.push({ package_id: i, coverage_country_codes: [iso, ...f.also.slice(0, N - j)] }); layout.regional.push(i); }
    for (const gb of f.daily.gb_per_day) { const i = id(); data.push({ package_id: i, daily_gb: gb, sellable_days: f.daily.days, coverage_country_codes: [iso] }); layout.daily.push(i); }
    countries[iso] = layout;
  }
  return { currency: 'USD', data, assortment: { countries } };
}
const serve = (facts) => async () => ({ status: 200, text: async () => JSON.stringify(answerFrom(facts)) });

/* The falsifying change: a destination an authored English sentence names leaves its country's regional plans. */
const TH_CLAIM = JSON.parse(read('seo/content-en/thailand.json')).plan_claims.find((c) => c.kind === 'regional_also' && c.codes.includes('MY'));
function falsified() {
  const f = clone(FACTS);
  f.countries.TH.also = f.countries.TH.also.filter((c) => c !== 'MY');
  return f;
}

/* Capture what the script prints (the ::warning:: annotations). */
async function capture(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { return { result: await fn(), out: lines.join('\n') }; } finally { console.log = orig; }
}

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'gpf-guard-'));
  const file = join(dir, 'facts.json');
  const summary = join(dir, 'summary.md');
  const kept = { ...clone(FACTS), updated: '2026-10-01' };
  writeFileSync(file, `${JSON.stringify(kept, null, 1)}\n`);
  return { dir, file, summary, before: readFileSync(file, 'utf8'), done: () => rmSync(dir, { recursive: true, force: true }) };
}


/* Since 2027-01-01 a hold records the contradicted sentences (seo/held-claims.mjs): the TH fixture move takes Malaysia
 * out of Thailand's regional plans, so every TH sentence naming Malaysia is listed — in English and in Spanish. */
function assertHeldTH(held, since) {
  assert.deepEqual(Object.keys(held), ['TH']);
  assert.equal(held.TH.since, since);
  assert.ok(Array.isArray(held.TH.claims) && held.TH.claims.length >= 2, 'the contradicted sentences are recorded');
  for (const c of held.TH.claims) {
    assert.deepEqual(Object.keys(c).sort(), ['file', 'problem', 'quote']);
    assert.match(c.file, /^seo\/content-(en|es)\/thailand\.json$/);
    assert.match(c.problem, /MY is not among the destinations TH's regional plans also cover/);
    assert.match(c.quote, /Malaysia|Malasia/);
  }
  assert.ok(held.TH.claims.some((c) => c.file === 'seo/content-en/thailand.json'), 'English listed');
  assert.ok(held.TH.claims.some((c) => c.file === 'seo/content-es/thailand.json'), 'Spanish listed');
}

test('the fixture answer reproduces the committed facts exactly (so the tests below change one fact and nothing else)', () => {
  assert.deepEqual(buildFacts(answerFrom(FACTS)).countries, FACTS.countries);
  assert.ok(TH_CLAIM, 'thailand.json names Malaysia in a regional_also claim — the fixture needs one');
  assert.ok(FACTS.countries.TH.also.includes('MY'));
});

test('a hold the bot committed never leaks into the fixture (2026-11-18: held TH turned 8 SEO refresh runs red)', () => {
  assert.equal('held' in FACTS, false, 'the fixture base carries no held list');
  assert.deepEqual(validateFacts(COMMITTED), [], 'the committed file, held list included, is a valid snapshot');
  const withHold = { ...clone(COMMITTED), held: { TH: { since: '2026-11-18' } } };
  const base = clone(withHold); delete base.held;
  assert.deepEqual(base.countries, FACTS.countries, 'stripping held changes nothing else');
});

test('the committed content holds against the committed facts, and English is discovered', async () => {
  const v = await contentValidators();
  assert.ok(v.some((x) => x.lang === 'en' && x.folder === 'seo/content-en'), 'the English validator is found');
  assert.deepEqual(await checkFactsAgainstContent(FACTS, FACTS), []);
});

test('per country: the contradicted country is HELD at its previous entry, every other country publishes', async () => {
  const s = sandbox();
  try {
    const next = falsified();
    next.countries.JP.local.gb = [...new Set([...next.countries.JP.local.gb, 777])].sort((x, y) => x - y); // a harmless move elsewhere
    const { result, out } = await capture(() => runUpdate({ fetchImpl: serve(next), today: '2026-10-28', file: s.file, summaryFile: s.summary }));
    assert.equal(result, 0, 'never blocks the Russian refresh');
    const written = JSON.parse(readFileSync(s.file, 'utf8'));
    assert.deepEqual(written.countries.TH, FACTS.countries.TH, 'TH keeps its previous entry (Malaysia still listed)');
    assert.ok(written.countries.JP.local.gb.includes(777), 'JP publishes its new facts');
    assertHeldTH(written.held, '2026-10-28');
    assert.equal(written.updated, '2026-10-28');
    assert.deepEqual(validateFacts(written), [], 'the merged file is a valid snapshot');
    assert.deepEqual(await checkFactsAgainstContent(FACTS, written), [], 'and no authored sentence contradicts it');
    assert.match(out, /::warning::.*contradict authored plan_claims.*HELD for TH since 2026-10-28.*seo\/content-en\/thailand\.json/);
    const report = readFileSync(s.summary, 'utf8');
    assert.ok(report.includes('`seo/content-en/thailand.json`'), 'the file');
    assert.ok(report.includes(`«${TH_CLAIM.quote}»`), 'the sentence');
    assert.match(report, /plan_claims\[\d+\]: MY is not among the destinations TH's regional plans also cover/, 'the claim');
    assert.match(report, /TH `also`: dropped MY; added —/, 'old fact vs new fact');
    assert.match(report, /Facts held at their previous entry for: \*\*TH\*\* since 2026-10-28 \(0 day\(s\)\)/);
    assert.match(report, /Countries whose facts moved in this snapshot \(2\): JP, TH\./);
    assert.match(report, /must hold under BOTH the old facts .* and the new ones/, 'the fix advice');
  } finally { s.done(); }
});

test('negative control: without the guard (the old behaviour) the same snapshot passes validateFacts and IS written', async () => {
  const s = sandbox();
  try {
    await capture(() => runUpdate({ fetchImpl: serve(falsified()), today: '2026-10-28', file: s.file, summaryFile: s.summary, validators: [] }));
    const written = JSON.parse(readFileSync(s.file, 'utf8'));
    assert.equal(written.updated, '2026-10-28');
    assert.equal(written.countries.TH.also.includes('MY'), false, 'the falsifying fact would have been published');
    assert.doesNotMatch(existsSync(s.summary) ? readFileSync(s.summary, 'utf8') : '', /contradict/);
  } finally { s.done(); }
});

test('a held country is flagged on EVERY run while the conflict lasts — and the file changes only when the held set does', async () => {
  const s = sandbox();
  try {
    let afterFirst = null;
    for (const today of ['2026-10-28', '2026-10-29', '2026-11-05']) {
      const { out } = await capture(() => runUpdate({ fetchImpl: serve(falsified()), today, file: s.file, summaryFile: s.summary }));
      assert.match(out, /::warning::.*HELD for TH since 2026-10-28/, `${today}: the annotation repeats`);
      if (!afterFirst) afterFirst = readFileSync(s.file, 'utf8');
      else assert.equal(readFileSync(s.file, 'utf8'), afterFirst, `${today}: no churn while the same set is held`);
    }
    const report = readFileSync(s.summary, 'utf8');
    assert.equal(report.match(/those countries HELD/g).length, 3, 'one report per run');
    for (const age of [0, 1, 8]) assert.ok(report.includes(`since 2026-10-28 (${age} day(s))`), `age ${age}`);
    // --check (run right after the update on every bot run) repeats the held list, and never fails on it
    const { result: checked, out: checkOut } = await capture(() => runCheck(s.file));
    assert.equal(checked, 0);
    assert.match(checkOut, /::warning file=seo\/content-en\/thailand\.json::SEO: TH удержан с 2026-10-28 — «[^»\n]*Malaysia[^»\n]*»/);
    assert.match(checkOut, /::warning file=seo\/content-es\/thailand\.json::SEO: TH удержан с 2026-10-28 — «[^»\n]*Malasia[^»\n]*»/);
    // the provider moves back: the hold ends by itself, the file loses `held`
    await capture(() => runUpdate({ fetchImpl: serve(FACTS), today: '2026-11-06', file: s.file, summaryFile: s.summary }));
    const back = JSON.parse(readFileSync(s.file, 'utf8'));
    assert.equal('held' in back, false);
    assert.deepEqual(back.countries, FACTS.countries);
  } finally { s.done(); }
});

test('validateFacts: a well-formed `held` passes, a malformed one is refused', () => {
  const ok = { ...clone(FACTS), held: { TH: { since: '2026-10-28' } } };
  assert.deepEqual(validateFacts(ok), []);
  const claim = { file: 'seo/content-en/thailand.json', quote: 'A sentence.', problem: 'plan_claims[0]: …' };
  assert.deepEqual(validateFacts({ ...clone(FACTS), held: { TH: { since: '2026-10-28', claims: [claim, { ...claim, quote: null }] } } }), [], 'claims recorded');
  for (const held of [[], { TH: {} }, { TH: { since: 'yesterday' } }, { RU: { since: '2026-10-28' } }, { TH: { since: '2026-10-28', price: 1 } },
    { TH: { since: '2026-10-28', claims: {} } }, { TH: { since: '2026-10-28', claims: [{ ...claim, file: 'seo/x.json' }] } },
    { TH: { since: '2026-10-28', claims: [{ ...claim, extra: 1 }] } }, { TH: { since: '2026-10-28', claims: [{ ...claim, problem: '' }] } },
    { TH: { since: '2026-10-28', claims: Array(21).fill(claim) } }]) {
    assert.notDeepEqual(validateFacts({ ...clone(FACTS), held }), [], JSON.stringify(held));
  }
});

test('holding the conflicting country is not enough → the whole previous file is kept', async () => {
  const s = sandbox();
  try {
    // a (fake) TH page whose claim breaks when JP moves: holding TH cannot cure it
    const v = [{ lang: 'xx', folder: 'seo/content-xx', dir: '/nowhere', mod: {
      contentSlugs: () => ['a'], loadContent: () => ({ iso: 'TH', plan_claims: [{ quote: 'Q' }] }),
      validateContent: (doc, { facts }) => (facts.countries.JP.local.gb.includes(777) ? ['plan_claims[0]: JP moved'] : []),
    } }];
    const next = clone(FACTS);
    next.countries.JP.local.gb = [...next.countries.JP.local.gb, 777].sort((x, y) => x - y);
    const { result, out } = await capture(() => runUpdate({ fetchImpl: serve(next), today: '2026-10-28', file: s.file, summaryFile: s.summary, validators: v }));
    assert.equal(result, 0);
    assert.equal(readFileSync(s.file, 'utf8'), s.before);
    assert.match(out, /snapshot NOT published \(kept snapshot dated 2026-10-01\)/);
    assert.match(readFileSync(s.summary, 'utf8'), /NOT published[\s\S]*\*\*27 day\(s\) old\*\*/);
  } finally { s.done(); }
});

test('throw paths never exit non-zero: a malformed previous entry, non-string problems, a throwing problem', async () => {
  // (a) a malformed previous entry (factsDiff once read f.local.gb of undefined while building the report)
  const s = sandbox();
  try {
    const prev = { ...clone(FACTS), updated: '2026-10-01' };
    prev.countries.DE = {};
    writeFileSync(s.file, `${JSON.stringify(prev, null, 1)}\n`);
    const { result } = await capture(() => runUpdate({ fetchImpl: serve(falsified()), today: '2026-10-28', file: s.file, summaryFile: s.summary }));
    assert.equal(result, 0);
    const written = JSON.parse(readFileSync(s.file, 'utf8'));
    assert.deepEqual(written.countries.DE, FACTS.countries.DE, 'the new (valid) DE replaces the malformed one');
    assertHeldTH(written.held, '2026-10-28');
    assert.deepEqual(factsDiff({ countries: { DE: {}, XX: null } }, FACTS).DE.also.added.length > 0, true);
  } finally { s.done(); }
  // (b) a validator returning a number and an object whose toString throws, on a country that cannot be held cleanly
  for (const weird of [42, { toString() { throw new Error('nope'); } }, null]) {
    const t = sandbox();
    try {
      const v = [{ lang: 'xx', folder: 'seo/content-xx', dir: '/nowhere', mod: {
        contentSlugs: () => ['a'], loadContent: () => ({ iso: 'TH', plan_claims: [] }),
        validateContent: (doc, { facts }) => (facts.countries.TH.also.includes('MY') ? [] : [weird]),
      } }];
      const { result, out } = await capture(() => runUpdate({ fetchImpl: serve(falsified()), today: '2026-10-28', file: t.file, summaryFile: t.summary, validators: v }));
      assert.equal(result, 0, String(typeof weird));
      assert.match(out, /::warning::/);
      assert.deepEqual(JSON.parse(readFileSync(t.file, 'utf8')).countries.TH, FACTS.countries.TH, 'TH is not published with the contradicting fact');
    } finally { t.done(); }
  }
  // (c) the report builder itself is defensive
  assert.doesNotThrow(() => conflictReport([{ file: 'f', lang: 'xx', iso: 'TH', problems: [{ problem: 7, quote: null }, { problem: { toString() { throw new Error('x'); } } }] }],
    { previous: { countries: { TH: { local: null } } }, next: { countries: null }, today: '2026-10-28' }));
});

test('a missing English validator is reported loudly (the facts still publish — there is nothing it would protect)', async () => {
  const s = sandbox();
  try {
    const next = clone(FACTS);
    next.countries.JP.local.gb = [...next.countries.JP.local.gb, 777].sort((x, y) => x - y);
    const { result, out } = await capture(() => runUpdate({ fetchImpl: serve(next), today: '2026-10-28', file: s.file, summaryFile: s.summary, validators: [] }));
    assert.equal(result, 0);
    assert.match(out, /::warning::global-plan-facts: no authored-content validator found for en/);
    assert.match(readFileSync(s.summary, 'utf8'), /no content validator for en/);
    assert.deepEqual(missingRequired([{ lang: 'en' }]), []);
  } finally { s.done(); }
});

test('the SEO refresh PR body shows every held sentence above the numbers, risk HIGH (2027-01-01: MV sat held a week as one line)', () => {
  const s = classify({ cacheBefore: { countries: [] }, cacheAfter: { countries: [] }, sheetsBefore: { sheets: {} }, sheetsAfter: { sheets: {} },
    catalogueBefore: [], catalogueAfter: [], urlsBefore: [], urlsAfter: [], lastmodBefore: null, lastmodAfter: null });
  const held = {
    TH: { since: '2026-10-28', claims: [
      { file: 'seo/content-en/thailand.json', quote: 'Regional plans that include Thailand also cover Malaysia.', problem: "plan_claims[5]: MY is not among the destinations TH's regional plans also cover" },
      { file: 'seo/content-es/thailand.json', quote: 'Los planes regionales también cubren Malasia.', problem: 'plan_claims[5]: MY …' }] },
    MV: { since: '2026-10-20' },
    '<x>': { since: 'bad' },
  };
  const md = renderMarkdown(s, { facts_held: held });
  assert.match(md, /## ⛔ Удержано проверкой каталога: 2/);
  assert.match(md, /### TH — удержано с 2026-10-28/);
  assert.match(md, /«Regional plans that include Thailand also cover Malaysia\.»/, 'the sentence itself');
  assert.match(md, /`seo\/content-en\/thailand\.json` → \/destinations\/thailand\/ \(опубликована\)/, 'the file and the published page');
  assert.match(md, /`seo\/content-es\/thailand\.json` → \/es\/esim\/thailand\/ \(скрыта\)/, 'a hidden language says so');
  assert.match(md, /### MV — удержано с 2026-10-20[\s\S]*предложения не записаны/, 'an older hold without sentences is still shown');
  assert.doesNotMatch(md, /<x>/, 'only ISO codes reach the body');
  assert.ok(md.indexOf('Удержано проверкой каталога') < md.indexOf('## CATALOGUE SEO REFRESH'), 'above the numbers');
  assert.match(md, /RISK: HIGH/);
  assert.match(md, /удержаны предложения, противоречащие каталогу: MV, TH/);
  const none = renderMarkdown(s, {});
  assert.doesNotMatch(none, /Удержано/);
  assert.doesNotMatch(none, /RISK: HIGH/, 'nothing held, nothing else moved → not HIGH');
  assert.match(read('scripts/seo-refresh-summary.mjs'), /facts_held: \(\(\) => \{ try \{ return readJson\(join\(ROOT, 'seo\/global-plan-facts\.json'\)\)\?\.held \|\| null; \} catch \{ return null; \} \}\)\(\)/);
  assert.match(read('scripts/seo-refresh-summary.mjs'), /const risk = riskOf\(summary, meta\);/, 'the printed risk level sees the hold too');
});
test('a snapshot that contradicts nothing is written as before', async () => {
  const s = sandbox();
  try {
    const next = clone(FACTS);
    next.countries.TH.local.gb = [...new Set([...next.countries.TH.local.gb, 777])].sort((a, b) => a - b); // a new volume: no sentence names one
    const { result, out } = await capture(() => runUpdate({ fetchImpl: serve(next), today: '2026-10-28', file: s.file, summaryFile: s.summary }));
    assert.equal(result, 0);
    // No annotation of the guard or of keep() (all `global-plan-facts:`) and no conflict line. The region pages'
    // informational `global-plan-facts regions:` warnings (#171) are a separate channel: this fake catalogue builds
    // region sets of its own.
    assert.doesNotMatch(out, /::warning::global-plan-facts:/);
    assert.doesNotMatch(out, /✗/);
    const written = JSON.parse(readFileSync(s.file, 'utf8'));
    assert.equal(written.updated, '2026-10-28');
    assert.ok(written.countries.TH.local.gb.includes(777));
    assert.equal(existsSync(s.summary), false, 'no report when nothing conflicts');
  } finally { s.done(); }
});

test('a guard that cannot run keeps the previous snapshot — an unconfirmed fact is never published', async () => {
  const s = sandbox();
  try {
    const broken = [{ lang: 'xx', folder: 'seo/content-xx', dir: s.dir, mod: { contentSlugs: () => { throw new Error('boom'); } } }];
    const next = clone(FACTS);
    next.countries.TH.local.gb = [...next.countries.TH.local.gb, 777].sort((a, b) => a - b);
    const { result, out } = await capture(() => runUpdate({ fetchImpl: serve(next), today: '2026-10-28', file: s.file, summaryFile: s.summary, validators: broken }));
    assert.equal(result, 0);
    assert.equal(readFileSync(s.file, 'utf8'), s.before);
    assert.match(out, /::warning::.*boom/);
    assert.match(readFileSync(s.summary, 'utf8'), /could not run — snapshot NOT published/);
  } finally { s.done(); }
});

test('only the conflicts the NEW facts cause are reported (a defect unrelated to the facts is not blamed on the catalogue)', async () => {
  const fake = (problemsFor) => [{ lang: 'xx', folder: 'seo/content-xx', dir: '/nowhere', mod: {
    contentSlugs: () => ['a'], loadContent: () => ({ iso: 'TH', plan_claims: [{ quote: 'Q' }] }),
    validateContent: (doc, { facts }) => problemsFor(facts),
  } }];
  const always = fake(() => ['sources[0].checked: 2099-01-01 is in the future']);
  assert.deepEqual(await checkFactsAgainstContent(FACTS, falsified(), { validators: always }), []);
  const caused = fake((f) => (f.countries.TH.also.includes('MY') ? [] : ['plan_claims[0]: MY is not among …']));
  const [c] = await checkFactsAgainstContent(FACTS, falsified(), { validators: caused });
  assert.deepEqual(c.problems, [{ problem: 'plan_claims[0]: MY is not among …', quote: 'Q' }]);
  assert.equal(c.file, 'seo/content-xx/a.json');
  // no previous snapshot: everything counts
  assert.equal((await checkFactsAgainstContent(null, falsified(), { validators: always })).length, 1);
});

test('language-agnostic: a content-<prefix>.mjs + content-<prefix>/ pair of any published language is discovered and checked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpf-seo-'));
  try {
    mkdirSync(join(dir, 'content-es'));
    writeFileSync(join(dir, 'content-es', 'tailandia.json'), '{}');
    writeFileSync(join(dir, 'content-es.mjs'), `
      export const contentSlugs = () => ['tailandia'];
      export const loadContent = () => ({ iso: 'TH', plan_claims: [{ quote: 'Los planes regionales también cubren Malasia.' }] });
      export const validateContent = (doc, { facts }) => (facts.countries.TH.also.includes('MY') ? [] : ['plan_claims[0]: MY is not among the destinations']);
    `);
    // a module without its folder, or a folder without its module, is not a validator
    writeFileSync(join(dir, 'content-de.mjs'), 'export const contentSlugs = () => []; export const loadContent = () => null; export const validateContent = () => [];');
    mkdirSync(join(dir, 'content-fr'));
    const v = await contentValidators({ seoDir: dir });
    assert.deepEqual(v.map((x) => x.lang), ['es']);
    // a module that does not keep the contract fails closed (the caller then keeps the previous snapshot)
    writeFileSync(join(dir, 'content-ko.mjs'), 'export const contentSlugs = () => [];');
    await assert.rejects(contentValidators({ seoDir: dir }), /content-ko\.mjs: a content validator exports/);
    const [c] = await checkFactsAgainstContent(FACTS, falsified(), { validators: v });
    assert.equal(c.lang, 'es');
    assert.equal(c.file, 'seo/content-es/tailandia.json');
    assert.equal(c.problems[0].quote, 'Los planes regionales también cubren Malasia.');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('factsDiff names what moved per country and field', () => {
  const d = factsDiff(FACTS, falsified());
  assert.deepEqual(Object.keys(d), ['TH']);
  assert.deepEqual(d.TH, { also: { removed: ['MY'], added: [] } });
});

test('the workflow commits the Russian catalogue whatever the facts step decides', () => {
  const wf = read('.github/workflows/refresh-catalog-cache.yml');
  const code = wf.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const step = code.slice(code.indexOf('- name: Refresh global plan facts'), code.indexOf('- name: Commit if changed'));
  // the guard lives inside the script, whose update mode always exits 0; no separate content check in the step that
  // could exit 1 and skip the commit
  assert.deepEqual(step.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('node ')),
    ['node scripts/update-global-plan-facts.mjs', 'node scripts/update-global-plan-facts.mjs --check']);
  assert.doesNotMatch(step, /content-en\.mjs|content-facts-guard/);
  assert.doesNotMatch(code, /continue-on-error/);
  // the commit step is the next step and decides on the catalogue on its own: a kept facts file is simply «no diff»
  const commit = code.slice(code.indexOf('- name: Commit if changed'));
  assert.match(commit, /git diff --quiet -- assets\/catalog\.json seo\/global-plan-facts\.json/);
  assert.match(commit, /git add assets\/catalog\.json seo\/global-plan-facts\.json\n/);
  assert.ok(code.indexOf('- name: Refresh global plan facts') > code.indexOf('- name: SEO coverage facts still hold'), 'after every RU guard');
  // the script's update path has no exit other than runUpdate's 0
  const script = read('scripts/update-global-plan-facts.mjs');
  assert.match(script, /process\.exit\(process\.argv\.includes\('--check'\) \? runCheck\(\) : await runUpdate\(\)\)/);
  assert.doesNotMatch(script.slice(script.indexOf('export async function runUpdate'), script.indexOf('function runCheck')), /return [1-9]|process\.exit|throw /);
});
