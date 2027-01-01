// seo/held-claims.mjs — held authored sentences are reported wherever a person looks (2027-01-01).
//
// MV was held from 2026-12-24 and AE from 2026-12-31: a `::warning::` on a green catalogue run and one line with two
// ISO codes in the SEO refresh PR body. Nobody acted and both sentences stayed live, contradicted by their own plan
// cards. These tests pin that a hold is now shown WITH its sentences in the PR body (seo/test-content-facts-guard.mjs),
// in the PR title, in the run summary of every SEO refresh — changed or not — and that the shadow verdict is never
// «auto» while anything is held. Reporting only: nothing here may fail a build or loosen a check.
//
// Run: node --test seo/test-held-claims.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { claimsFor, heldEntryProblems, heldList, pageOf, titleSuffix, renderHeldSection, annotations, MAX_CLAIMS_PER_COUNTRY } from './held-claims.mjs';
import { classify } from '../scripts/seo-auto-publish-shadow.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WF = readFileSync(join(ROOT, '.github/workflows/seo-refresh-pr.yml'), 'utf8');

const CLAIM = { file: 'seo/content-en/uae.json', quote: 'Some regional plans that include the UAE also cover Oman.', problem: "plan_claims[6]: OM is not among the destinations AE's regional plans also cover" };
const FACTS = { held: { MV: { since: '2026-12-24' }, AE: { since: '2026-12-31', claims: [CLAIM] } } };

test('claimsFor: one entry per contradicted sentence of that country, bounded', () => {
  const conflicts = [
    { iso: 'AE', file: 'seo/content-en/uae.json', problems: [{ problem: 'p1', quote: 'q1' }, { problem: 'p2', quote: null }] },
    { iso: 'MV', file: 'seo/content-en/maldives.json', problems: [{ problem: 'p3', quote: 'q3' }] },
  ];
  assert.deepEqual(claimsFor(conflicts, 'AE'), [
    { file: 'seo/content-en/uae.json', quote: 'q1', problem: 'p1' },
    { file: 'seo/content-en/uae.json', quote: null, problem: 'p2' }]);
  const many = [{ iso: 'AE', file: 'seo/content-en/uae.json', problems: Array.from({ length: 30 }, (_, i) => ({ problem: `p${i}`, quote: 'q' })) }];
  assert.equal(claimsFor(many, 'AE').length, MAX_CLAIMS_PER_COUNTRY);
  assert.deepEqual(claimsFor(conflicts, 'TH'), []);
});

test('heldEntryProblems: since alone (older holds) and since + claims pass; anything else is named', () => {
  assert.deepEqual(heldEntryProblems('AE', { since: '2026-12-31' }), []);
  assert.deepEqual(heldEntryProblems('AE', { since: '2026-12-31', claims: [CLAIM, { ...CLAIM, quote: null }] }), []);
  for (const bad of [null, [], {}, { since: 'x' }, { since: '2026-12-31', other: 1 }, { since: '2026-12-31', claims: [{ ...CLAIM, file: '/etc/passwd' }] },
    { since: '2026-12-31', claims: [{ ...CLAIM, quote: '' }] }, { since: '2026-12-31', claims: [{ file: CLAIM.file, problem: 'p' }] }]) {
    assert.notDeepEqual(heldEntryProblems('AE', bad), [], JSON.stringify(bad));
  }
});

test('pageOf: English pages are /destinations/ and published; other languages are /<prefix>/esim/ and hidden (EN-only since 2026-11-09)', () => {
  assert.deepEqual(pageOf('seo/content-en/uae.json'), { path: '/destinations/uae/', public: true });
  assert.deepEqual(pageOf('seo/content-es/maldives.json'), { path: '/es/esim/maldives/', public: false });
  assert.deepEqual(pageOf('seo/x.json'), { path: null, public: false });
});

test('heldList: sorted, aged, tolerant — a malformed entry is still listed, a non-ISO key never is', () => {
  const l = heldList({ held: { ...FACTS.held, '<x>': { since: 'bad' }, TH: { since: 'nope' } } }, '2027-01-01');
  assert.deepEqual(l.map((h) => [h.iso, h.since, h.days]), [['AE', '2026-12-31', 1], ['MV', '2026-12-24', 8], ['TH', null, null]]);
  assert.deepEqual(heldList(null), []);
  assert.deepEqual(heldList({ held: [] }), []);
});

test('title suffix, section and annotations name the country, the sentence and the page', () => {
  const l = heldList(FACTS, '2027-01-01');
  assert.equal(titleSuffix(l), ' — ⚠ удержано: AE, MV');
  assert.equal(titleSuffix([]), '');
  const md = renderHeldSection(l);
  assert.match(md, /^## ⛔ Удержано проверкой каталога: 2/);
  assert.match(md, /само предложение остаётся на странице/, 'says plainly that the page is wrong now');
  assert.match(md, /### AE — удержано с 2026-12-31 \(1 дн\.\)/);
  assert.match(md, /`seo\/content-en\/uae\.json` → \/destinations\/uae\/ \(опубликована\)/);
  assert.match(md, /«Some regional plans that include the UAE also cover Oman\.»/);
  assert.match(md, /### MV — удержано с 2026-12-24 \(8 дн\.\)[\s\S]*предложения не записаны/);
  assert.equal(renderHeldSection([]), '');
  const a = annotations(l);
  assert.deepEqual(a, [
    '::warning file=seo/content-en/uae.json::SEO: AE удержан с 2026-12-31 — «Some regional plans that include the UAE also cover Oman.»',
    '::warning::SEO: MV удержан с 2026-12-24 — предложение противоречит каталогу (seo/global-plan-facts.json → held)']);
});

test('the section escapes markdown: a quote cannot open a link, a table or an HTML tag in the PR body', () => {
  const md = renderHeldSection(heldList({ held: { AE: { since: '2026-12-31', claims: [{ ...CLAIM, quote: 'a [x](https://e.vil) | <b>*y*</b>\nz' }] } } }));
  assert.doesNotMatch(md, /\[x\]\(https/);
  assert.doesNotMatch(md, /<b>/);
  assert.match(md, /«a \\\[x\\\]\(https:\/\/e\.vil\) \\\| \\<b\\>\\\*y\\\*\\<\/b\\> z»/);
});

test('the CLI reads the committed file and always exits 0', () => {
  for (const flag of ['--report', '--annotations', '--title-suffix']) {
    execFileSync('node', ['seo/held-claims.mjs', flag], { cwd: ROOT, stdio: 'pipe' });   // throws on a non-zero exit
  }
});

test('workflow: the PR title carries the suffix; a report step runs on EVERY run, before the no-change exit', () => {
  assert.match(WF, /TITLE="chore\(seo\): refresh pages after catalogue update\$\(node seo\/held-claims\.mjs --title-suffix\)"/);
  const i = WF.indexOf('- name: Удержанные предложения');
  assert.ok(i > 0, 'the report step exists');
  const step = WF.slice(i, WF.indexOf('\n\n', i));
  assert.match(step, /id: held/);
  assert.match(step, /if: always\(\)/, 'runs on a green run, a red run and a run with nothing to publish');
  assert.match(step, /node seo\/held-claims\.mjs --annotations\n/);
  assert.match(step, /node seo\/held-claims\.mjs --report >> "\$GITHUB_STEP_SUMMARY"/);
  assert.doesNotMatch(step, /\|\|\s*true|continue-on-error/, 'nothing swallowed');
  assert.ok(i < WF.indexOf('- name: Ничего не изменилось'), 'before the no-change step');
  assert.ok(i > WF.indexOf('- name: Pull request'), 'after the PR step (the body already carries the section)');
});

test('shadow: anything held → never «auto»; nothing held → unchanged', () => {
  const countries = JSON.stringify({ countries: [{ slug: 'brazil' }] });
  const sitemap = '<urlset><url><loc>https://magicesim.store/ru/esim/brazil/</loc></url></urlset>';
  const base = { 'seo/catalogue-countries.json': countries, 'sitemap.xml': sitemap, 'seo/suppressed-claims.json': '{"entries":[]}',
    'seo/sitemap-lastmod.json': '{"pages":{"a":{"lastmod":"2026-11-01"}}}', 'ru/esim/brazil/index.html': '<p>23 тарифа · от 300 ₽</p>' };
  const after = { ...base, 'ru/esim/brazil/index.html': '<p>27 тарифов · от 250 ₽</p>', 'seo/sitemap-lastmod.json': '{"pages":{"a":{"lastmod":"2026-11-03"}}}' };
  const run = (aft) => classify({ porcelain: ' M ru/esim/brazil/index.html\n M seo/sitemap-lastmod.json', gates: 'success', browser: 'success',
    before: (p) => (p in base ? base[p] : null), after: (p) => (p in aft ? aft[p] : null) });
  assert.equal(run(after).verdict, 'auto');
  const held = run({ ...after, 'seo/global-plan-facts.json': JSON.stringify(FACTS) });
  assert.notEqual(held.verdict, 'auto');
  assert.deepEqual(held.reasons.find((r) => r.code === 'facts_held'), { code: 'facts_held', detail: ['AE', 'MV'] });
});
