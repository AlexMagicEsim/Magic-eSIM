// Operator names are checked against the BLOCK their sentence is about.
//
// The gap (found fact-checking catalogue PR #188, 2026-10-28): the only operator
// fact was one set merged over every package of a country, and no rule compared
// a name with it at all. Catalogue b493e787 moved all ten local Chilean packages
// from WOM to movistar / CLARO CL; WOM survived only on a multi-country daily
// plan — and «местные тарифы Чили — на сети WOM» would have stayed green.
//
// The first tests run on exactly that case (and Curaçao Digicel → Chippie, UAE
// Etisalat) with REAL catalogue data — frozen 2026-10-29 into
// test/fixtures/network-claims-2026-10-29.json, so an ordinary provider move
// cannot turn the SEO refresh red with no page at stake. The rule tests use
// small synthetic layouts. Only the corpus test at the end reads the live
// snapshot: it goes red on an authoring error, or when a real move falsifies a
// claim that seo/suppressed-claims.json does not list (the page would print it).
// A recorded one is left out of its page by page-claims.mjs and rewritten by a
// person — since 2026-11-12 a provider's operator move no longer stops the build.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkNetworkClaims, evaluateNetworkClaims, operatorLexicon, operatorMentions, networksByBlock, blockRows, bareMentions, loadCatalogDoc,
} from './network-claims.mjs';
import { catalogueProblems } from './content-review.mjs';
import { sentencesOf } from './coverage-claims.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOC = loadCatalogDoc();                    // live — corpus and sheet consistency only
const FIX = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/network-claims-2026-10-29.json'), 'utf8'));
const LEX = operatorLexicon(FIX.packages);
const LIVE_LEX = operatorLexicon(DOC.packages);
const run = (profile, slug, doc = FIX) => checkNetworkClaims(profile, slug, { doc, lexicon: operatorLexicon(doc.packages) });
const one = (text, claims, extra = {}) => ({ faq: [{ q: 'Вопрос?', a: text }], ...(claims ? { network_claims: claims } : {}), ...extra });
const claim = (text, block, operators, more = {}) => ({ id: 'c', anchors: [{ field: 'faq[0].a', text }], block, operators, ...more });

// ------------------------------------------------------------ the real cases

const CHILE_LOCAL_WOM = 'По данным каталога местные тарифы Чили — на сети WOM.';

test('FIRST: a Chile sentence putting WOM on the LOCAL plans fails (real data, frozen 2026-10-29)', () => {
  // Precondition, so this test cannot pass for a reason it does not name: in the
  // snapshot WOM is listed on Chile's page, but not by a local plan.
  const nb = networksByBlock(FIX, 'CL');
  assert.ok(nb, 'в фикстуре нет раскладки для CL');
  assert.ok(!nb.local.includes('WOM'), `предпосылка: у местных тарифов CL WOM быть не должно (${nb.local.join(', ')})`);
  assert.ok(Object.values(nb).some((l) => l.includes('WOM')), 'предпосылка: WOM указан в каком-то блоке страницы CL');

  const p = run(one(CHILE_LOCAL_WOM, [claim(CHILE_LOCAL_WOM, 'local', ['WOM'])]), 'chile');
  assert.ok(p.some((x) => /«WOM» не указан ни у одного тарифа в блок местных тарифов/.test(x)), p.join('\n'));
  // …and the message names where WOM actually is.
  assert.ok(p.some((x) => /он есть только в: блок «Трафик на каждый день»/.test(x)), p.join('\n'));
});

test('the same sentence with no block at all fails too — it is never guessed', () => {
  const p = run(one(CHILE_LOCAL_WOM), 'chile');
  assert.ok(p.some((x) => /«WOM» в faq\[0\]\.a без network_claims/.test(x)), p.join('\n'));
});

test('the same sentence attributed to the REGIONAL block passes when that block lists WOM', () => {
  // Synthetic: in today's snapshot Chile's regional plans list no operator at
  // all (WOM is on a multi-country DAILY plan) — the next test pins that.
  const doc = {
    packages: [
      { package_id: 'l1', name: 'Chile 3GB', networks: [{ operator: 'movistar' }, { operator: 'CLARO CL' }] },
      { package_id: 'r1', name: 'South America 5GB', networks: [{ operator: 'WOM' }, { operator: 'Personal' }] },
    ],
    assortment: { countries: { CL: { local: ['l1'], regional: ['r1'], daily: [] } } },
  };
  const t = 'WOM указан у региональных тарифов, покрывающих Чили.';
  assert.deepEqual(run(one(t, [claim(t, 'regional', ['WOM'])]), 'chile', doc), []);
  assert.ok(run(one(t, [claim(t, 'local', ['WOM'])]), 'chile', doc).length, 'тот же WOM в local должен падать');
});

test('real data: WOM in Chile is a DAILY-block fact, not a regional one', () => {
  const t = 'WOM указан у многостранового пакета в блоке «Трафик на каждый день».';
  assert.deepEqual(run(one(t, [claim(t, 'daily', ['WOM'])]), 'chile'), []);
  const p = run(one(t, [claim(t, 'regional', ['WOM'])]), 'chile');
  assert.ok(p.length, 'в снимке региональные тарифы Чили WOM не указывают');
});

test('movistar and CLARO CL for the Chilean local plans pass', () => {
  const t = 'По данным каталога местные тарифы Чили — на сетях movistar и CLARO CL.';
  assert.deepEqual(run(one(t, [claim(t, 'local', ['movistar', 'CLARO CL'], { every: true, only: true })]), 'chile'), []);
});

test('Curaçao: «Digicel» fails in every block (none lists it), «Chippie» passes', () => {
  const nb = networksByBlock(FIX, 'CW');
  assert.ok(nb && !Object.values(nb).some((l) => l.includes('Digicel')), 'предпосылка: Digicel на странице CW не указан');
  const bad = 'По данным каталога местные тарифы Кюрасао — на сети Digicel.';
  for (const block of ['local', 'regional', 'daily']) {
    const p = run(one(bad, [claim(bad, block, ['Digicel'])]), 'curacao');
    assert.ok(p.some((x) => /«Digicel» не указан ни у одного тарифа.*ни в одном блоке страницы/.test(x)), `${block}: ${p.join('\n')}`);
  }
  assert.ok(run(one(bad), 'curacao').length, 'без network_claims Digicel тоже должен падать');
  const good = 'По данным каталога местные тарифы Кюрасао — на сети Chippie.';
  assert.deepEqual(run(one(good, [claim(good, 'local', ['Chippie'], { every: true, only: true })]), 'curacao'), []);
});

test('a name the catalogue no longer lists anywhere is still detected (EXTRA_OPERATORS)', () => {
  const empty = operatorLexicon([]);
  assert.deepEqual(operatorMentions('Местные тарифы — на сети Digicel.', empty), ['Digicel']);
  assert.deepEqual(operatorMentions('Местные тарифы — на сети Билайн.', empty), ['Билайн']);
});

// ------------------------------------------------------------ the rule

const SYN = {
  packages: [
    { package_id: 'a', name: 'X 1GB', data_gb: 1, validity_days: 30, networks: [{ operator: 'Alpha' }, { operator: 'Beta' }] },
    { package_id: 'b', name: 'X 3GB', data_gb: 3, validity_days: 30, networks: [{ operator: 'Alpha' }] },
    { package_id: 'c', name: 'X 10GB', data_gb: 10, validity_days: 30, networks: [] },
    { package_id: 'r', name: 'Region 5GB', data_gb: 5, validity_days: 30, networks: [{ operator: 'Gamma' }, { operator: 'Alpha' }] },
    { package_id: 'd', name: 'X 1GB/Day', plan_type: 'DAILY', daily_gb: 1, validity_days: 30, networks: [{ operator: 'Alpha' }] },
  ],
  assortment: { countries: { CL: { local: ['a', 'b', 'c'], regional: ['r'], daily: ['d'] } } },
};
const SYN_LEX = operatorLexicon(SYN.packages);
const syn = (profile) => checkNetworkClaims(profile, 'chile', { doc: SYN, lexicon: SYN_LEX });

test('every / only / all_listed / packages / exclusive each fire on their own case', () => {
  const t = 'Местные тарифы — на сети Alpha.';
  assert.deepEqual(syn(one(t, [claim(t, 'local', ['Alpha'])])), []);
  assert.deepEqual(syn(one(t, [claim(t, 'local', ['Alpha'], { every: true })])), [], 'c без сети every не нарушает');
  assert.ok(syn(one(t, [claim(t, 'local', ['Alpha'], { only: true })])).some((x) => /only — у a .* Beta/.test(x)));
  assert.ok(syn(one(t, [claim(t, 'local', ['Alpha'], { all_listed: true })])).some((x) => /all_listed — у c/.test(x)));
  assert.ok(syn(one(t, [claim(t, 'local', ['Alpha'], { exclusive: true })])).some((x) => /exclusive — «Alpha» указан и в/.test(x)));
  const tb = 'У пакета на 1 ГБ — Alpha и Beta.';
  const card = (gb) => ({ block: 'local', attrs: { data_gb: gb, validity_days: 30 } });
  assert.deepEqual(syn(one(tb, [claim(tb, 'local', ['Alpha', 'Beta'], { basis: [card(1)], every: true, only: true })])), []);
  assert.ok(syn(one(tb, [claim(tb, 'local', ['Alpha', 'Beta'], { basis: [card(3)] })])).some((x) => /у продукта b .* «Beta» не указан/.test(x)));
  assert.ok(syn(one(tb, [claim(tb, 'local', ['Alpha', 'Beta'], { basis: [card(5)] })])).some((x) => /нет карточки local 5 ГБ \/ 30 дн\./.test(x)), 'the 5 GB card is regional');
  assert.ok(syn(one(tb, [claim(tb, 'local', ['Alpha', 'Beta'], { packages: ['a'] })])).some((x) => /id поставщика не допускается/.test(x)));
  assert.ok(syn(one(tb, [claim(tb, 'local', ['Alpha', 'Beta'], { basis: [{ ...card(5), block: 'regional' }] })])).some((x) => /не блок утверждения «local»/.test(x)));
  // What the cards no longer say is the catalogue's word (the sentence is left out); a wrong claim is the author's.
  const kinds = evaluateNetworkClaims(one(tb, [claim(tb, 'local', ['Alpha', 'Beta'], { basis: [card(3)] })]), 'chile', { doc: SYN, lexicon: SYN_LEX });
  assert.deepEqual([...new Set(kinds.map((x) => x.kind))], ['catalogue']);
  const wrong = evaluateNetworkClaims(one(tb, [claim(tb, 'local', ['Alpha', 'Beta'], { packages: ['a'] })]), 'chile', { doc: SYN, lexicon: SYN_LEX });
  assert.ok(wrong.some((x) => x.kind === 'authoring'));
  const tg = 'Gamma указан только у региональных тарифов.';
  assert.deepEqual(syn(one(tg, [claim(tg, 'regional', ['Gamma'], { exclusive: true })])), []);
});

test('a sentence about two blocks needs a claim for each name', () => {
  const t = 'У местных — Beta, у региональных — Gamma.';
  assert.ok(syn(one(t, [claim(t, 'local', ['Beta'])])).some((x) => /«Gamma» в faq\[0\]\.a без network_claims/.test(x)));
  assert.deepEqual(syn(one(t, [claim(t, 'local', ['Beta']), { ...claim(t, 'regional', ['Gamma']), id: 'c2' }])), []);
});

// 2026-12-24: the «Africa (23 areas)» family brought the catalogue names «Only» and «Access»; the case-blind match
// read 31 ordinary EN/ES sentences as operator names and stopped the SEO refresh at four slots in a row
// (51522814098, 51526011314, 51551153244, 51580753473). Frozen names, real sentences from seo/content-en.
test('a catalogue name spelled like an ordinary word: strict in Russian prose, as written + network word in Latin prose', () => {
  const lex = operatorLexicon([{ networks: [{ operator: 'Only' }, { operator: 'Access' }, { operator: 'AirtelTigo' }, { operator: 'INWI' }] }]);
  // Ordinary English — never a name (the false positives of 2026-12-24).
  for (const s of ['A local plan covers France only.', 'Only if your mobile subscription comes from an EU or EEA country, or from Ukraine or Moldova.',
    'Athens International Airport has free Wi-Fi in the terminal, ATH Free Wifi: choose Internet Access for a session of 120 minutes.',
    'UK government travel advice says access to some eSIM services is restricted in Turkey.']) {
    assert.deepEqual(operatorMentions(s, lex), [], s);
  }
  // An English sentence about networks or plans that names it as written still counts.
  assert.deepEqual(operatorMentions('In Réunion the local plans run on the Only network.', lex), ['Only']);
  // Russian prose: a Latin word is a name by its script — no network word needed, any case.
  assert.deepEqual(operatorMentions('У местных — Only, у региональных — Access.', lex).sort(), ['Access', 'Only']);
  assert.deepEqual(operatorMentions('На Реюньоне это only.', lex), ['only']);
  // A shape no ordinary word has stays plain everywhere.
  assert.deepEqual(operatorMentions('Coverage in Ghana is AirtelTigo; in Morocco inwi.', lex).sort(), ['AirtelTigo', 'inwi']);
  // A hand-listed name stays plain, whatever its shape (EXTRA_OPERATORS): «Turkcell» in plain English prose.
  const curated = operatorLexicon([{ networks: [{ operator: 'Turkcell' }] }]);
  assert.deepEqual(operatorMentions('Istanbul visitors often see Turkcell signs.', curated), ['Turkcell']);
  // And an EN/ES text naming one in a network sentence still fails the corpus rule.
  assert.equal(bareMentions(['The regional plans list Only as the network in Réunion.'], lex).length, 1);
});

test('a claim must be about its own sentence: whole sentence, and the operator in it', () => {
  const t = 'Местные тарифы — на сети Alpha. Второе предложение.';
  assert.ok(syn(one(t, [claim('Местные тарифы — на сети', 'local', ['Alpha'])])).some((x) => /не целое предложение/.test(x)));
  const s = 'Местные тарифы — на сети Alpha.';
  assert.ok(syn(one(t, [claim(s, 'local', ['Alpha', 'Beta'])])).some((x) => /оператора «Beta» нет в цитате/.test(x)));
  assert.ok(syn(one(t, [claim(s, 'global', ['Alpha'])])).some((x) => /block «global»/.test(x)));
});

test('no layout for the country → every operator claim fails, never passes', () => {
  const t = 'Местные тарифы — на сети Alpha.';
  const p = checkNetworkClaims(one(t, [claim(t, 'local', ['Alpha'])]), 'chile', { doc: { packages: SYN.packages, assortment: { countries: {} } }, lexicon: SYN_LEX });
  assert.ok(p.some((x) => /нет раскладки/.test(x)), p.join('\n'));
});

test('a waiver needs a reason and a source the profile lists, and expires with the name', () => {
  const t = 'По данным регулятора, сети 5G развернули операторы Alpha и Beta.';
  const src = 'https://regulator.example/5g';
  const w = { field: 'faq[0].a', text: t, reason: 'факт регулятора о сетях страны, не о тарифах', source: src };
  assert.deepEqual(syn(one(t, null, { network_claims_waived: [w], sources: [`${src} — 5G; проверено 2026-10-29`] })), []);
  assert.ok(syn(one(t, null, { network_claims_waived: [w], sources: [] })).some((x) => /не указан в sources/.test(x)));
  // The same URL, not a prefix of a longer one (review of #190, O4).
  assert.ok(syn(one(t, null, { network_claims_waived: [{ ...w, source: 'https://regulator.example/' }], sources: [`${src} — 5G`] })).some((x) => /не указан в sources/.test(x)));
  assert.deepEqual(syn(one(t, null, { network_claims_waived: [{ ...w, source: 'https://other.example/a' }], sources: [`https://x.example/b — …; https://other.example/a — 5G`] })), []);
  assert.ok(syn(one(t, null, { network_claims_waived: [{ ...w, reason: 'так надо' }], sources: [src] })).some((x) => /reason/.test(x)));
  const plain = 'Сети 5G в стране есть.';
  assert.ok(syn(one(plain, null, { network_claims_waived: [{ ...w, text: plain }], sources: [src] })).some((x) => /исключение устарело/.test(x)));
});

test('FIRST for the cue: an ambiguous name beside a PLAN word, with no «сеть» or «оператор», is detected', () => {
  // The review of #190 found these passing with no claim at all.
  for (const t of [
    'По данным каталога у местных тарифов ОАЭ указан Du.',
    'Тарифы работают с сетями Du.',
    'Местные пакеты работают через MEO и NOS.',
    'По данным каталога местные тарифы — у Salt.',
    'Местные тарифы\u00a0—\u00a0у  Salt.',
  ]) {
    assert.ok(operatorMentions(t, LEX).length, `не распознано: «${t}»`);
    const p = run(one(t), 'uae');
    assert.ok(p.some((x) => /без network_claims/.test(x)), `«${t}» прошло без утверждения`);
  }
  // A quoted package title is ours, not an operator — even beside «пакеты».
  assert.deepEqual(operatorMentions('Бруней вместе с Малайзией покрывают пакеты «Brunei Plus» из блока «Региональные тарифы».', LEX), []);
  // …but an operator quoted alone still counts.
  assert.deepEqual(operatorMentions('Местные тарифы — на сети «Salt».', LEX), ['Salt']);
});

test('ordinary words that are also operator names count only beside a network word', () => {
  // «Brunei Plus» (a package family), «Free Wi-Fi», «One UI»: no network word, no operator.
  assert.deepEqual(operatorMentions('Пакеты «Brunei Plus» покрывают три страны.', LEX), []);
  assert.deepEqual(operatorMentions('Athens airport has free Wi-Fi in the terminal, ATH Free Wifi.', LEX), []);
  assert.deepEqual(operatorMentions('Is there free Wi-Fi at the airport? Yes.', LEX), []);
  // Beside one, they do.
  assert.deepEqual(operatorMentions('Частоты распределены между операторами Salt и Swisscom.', LEX).sort(), ['Salt', 'Swisscom']);
  assert.deepEqual(operatorMentions('у локальных тарифов это сеть Du', LEX), ['Du']);
  // «3» is never a name («3 ГБ на сети …»).
  assert.ok(!operatorMentions('3 ГБ на сети Metfone.', LEX).includes('3'));
  // Case: the catalogue spells it «movistar» and «Movistar»; both are one name.
  assert.deepEqual(operatorMentions('на сети MOVISTAR', LEX), ['MOVISTAR']);
});

test('the rule is wired into catalogueProblems (what npm test and the refresh job run)', () => {
  const p = catalogueProblems(one(CHILE_LOCAL_WOM), 'chile');
  assert.ok(p.some((x) => /«WOM».*без network_claims/.test(x)), p.join('\n'));
});

// ------------------------------------------------------------ the fact sheet

test('the fact sheet keeps operators per block, the same ones the gate reads', () => {
  const { sheets } = JSON.parse(readFileSync(join(ROOT, 'seo/fact-sheets.json'), 'utf8'));
  let n = 0;
  for (const [slug, s] of Object.entries(sheets)) {
    assert.ok('networks_by_block' in s, `${slug}: нет networks_by_block — пересоберите node seo/fact-sheet.mjs`);
    assert.deepEqual(s.networks_by_block, networksByBlock(DOC, s.iso), `${slug}: networks_by_block расходится со снимком`);
    n++;
  }
  assert.ok(n >= 190, `проверено ${n} фактшитов`);
  // A stale sheet is refused by the gate itself.
  const stale = { ...sheets.chile, networks_by_block: { ...sheets.chile.networks_by_block, local: ['__stale__'] } };
  assert.ok(catalogueProblems({}, 'chile', { sheetsBySlug: { chile: stale } }).some((x) => /networks_by_block не совпадает/.test(x)));
});

test('blockRows reads the layout, not a new definition of the blocks', () => {
  const rows = blockRows(DOC, 'CL');
  const L = DOC.assortment.countries.CL;
  for (const b of ['local', 'regional', 'daily']) assert.deepEqual(rows[b].map((r) => r.id), L[b]);
});

// ------------------------------------------------------------ the corpus

// An operator the provider stops listing is the CATALOGUE's move, like a coverage or a price move (page-claims.mjs,
// #199): the generator leaves the sentence out and records it in seo/suppressed-claims.json, which the refresh PR
// carries — a person rewrites it. Until 2026-11-12 this test failed on that move too, so every operator change by a
// provider (Tanzania Airtel → tiGO, 16c10e9a0) stopped the SEO refresh with nothing false on any page. What still
// fails: every AUTHORING error, and a falsified claim the record does not list (the page would print it).
function corpusProblems(profiles, doc, recorded) {
  const authoring = [];
  const unrecorded = [];
  for (const [slug, profile] of profiles) {
    for (const x of evaluateNetworkClaims(profile, slug, { doc })) {
      if (x.kind === 'authoring') authoring.push(`${slug}.json: ${x.msg}`);
      else if (!recorded.has(`${slug}/${x.claim}`)) unrecorded.push(`${slug}.json: ${x.msg}`);
    }
  }
  return { authoring, unrecorded };
}

test('every RU profile: each operator name is anchored to its block; one the catalogue no longer bears out is left out of its page', () => {
  const dir = join(ROOT, 'seo/content-profiles');
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  const recorded = new Set(JSON.parse(readFileSync(join(ROOT, 'seo/suppressed-claims.json'), 'utf8')).entries
    .filter((x) => x.source === 'network_claims').map((x) => `${x.slug}/${x.id}`));
  const profiles = files.map((f) => [f.slice(0, -5), JSON.parse(readFileSync(join(dir, f), 'utf8'))]);
  const { authoring, unrecorded } = corpusProblems(profiles, DOC, recorded);
  assert.ok(files.length >= 66, `проверено ${files.length} профилей`);
  assert.deepEqual(authoring, [], authoring.join('\n'));
  assert.deepEqual(unrecorded, [], `утверждение опровергнуто каталогом, но не записано в seo/suppressed-claims.json — страница его напечатала бы:\n${unrecorded.join('\n')}`);
});

test('the corpus rule on the Tanzania move: unrecorded → fails, recorded → passes, an authoring error fails either way', () => {
  const old = one(TZ_OLD, [claim(TZ_OLD, 'local', ['Airtel'], { id: 'g3-line-airtel', basis: tzBasis([[1, 7], [20, 30]]) })]);
  old.network_claims[0].id = 'g3-line-airtel';
  assert.ok(corpusProblems([['tanzania', old]], TZ_FIX, new Set()).unrecorded.some((m) => /tiGO/.test(m)));
  assert.deepEqual(corpusProblems([['tanzania', old]], TZ_FIX, new Set(['tanzania/g3-line-airtel'])), { authoring: [], unrecorded: [] });
  const bare = one(TZ_OLD); // the same sentence with no claim at all
  assert.ok(corpusProblems([['tanzania', bare]], TZ_FIX, new Set(['tanzania/g3-line-airtel'])).authoring.length > 0);
});

// The detector is alive whatever the corpus holds: a name from TODAY's catalogue, written into prose with no claim,
// is an authoring error. Replaces «at least 8 profiles name an operator», which tied a green build to how many pages
// mention one (exactly 8 on 2026-11-12 — rewriting the Tanzania sentence without its operator would have reddened it).
test('the detector still sees an operator from the live catalogue, and a name with no claim still fails', () => {
  const name = [...new Set(DOC.packages.flatMap((p) => (Array.isArray(p.networks) ? p.networks : []).map((n) => n && n.operator)))]
    .filter((n) => typeof n === 'string' && /^[A-Z][A-Za-z]{3,}$/.test(n)).sort()[0];
  assert.ok(name, 'в живом каталоге нет ни одного оператора — снимок неполный?');
  const sentence = `По данным каталога местные тарифы — на сети ${name}.`;
  assert.ok(operatorMentions(sentence, LIVE_LEX).includes(name), `детектор не видит «${name}»`);
  const p = evaluateNetworkClaims(one(sentence), 'probe', { doc: DOC, lexicon: LIVE_LEX });
  assert.ok(p.some((x) => x.kind === 'authoring' && x.msg.includes(name)), p.map((x) => x.msg).join('\n'));
});

const visible = (html) => html
  .replace(/<script(?![^>]*ld\+json)[^>]*>[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ');

test('the six legacy pages and the EN/ES authored content name no operator (no claim format there)', () => {
  const found = [];
  for (const slug of ['malaysia', 'maldives', 'mexico', 'brazil', 'greece', 'cyprus']) {
    for (const m of bareMentions([visible(readFileSync(join(ROOT, `ru/esim/${slug}/index.html`), 'utf8'))], LIVE_LEX)) found.push(`legacy ${slug}: ${m.name} — «${m.sentence.slice(0, 120)}»`);
  }
  const strings = (v, out = []) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!['sources', 'plan_claims'].includes(k)) strings(x, out);
    return out;
  };
  let n = 0;
  for (const d of ['seo/content-en', 'seo/content-es']) {
    for (const f of readdirSync(join(ROOT, d)).filter((x) => x.endsWith('.json'))) {
      n++;
      for (const m of bareMentions(strings(JSON.parse(readFileSync(join(ROOT, d, f), 'utf8'))), LIVE_LEX)) found.push(`${d}/${f}: ${m.name} — «${m.sentence.slice(0, 120)}»`);
    }
  }
  assert.ok(n >= 31, `проверено ${n} файлов EN/ES`);
  assert.deepEqual(found, [], `оператор в тексте без формата утверждений — уберите имя или заведите формат:\n${found.join('\n')}`);
});

test('negative control: the old UAE sentence fails (real data, frozen 2026-10-29)', () => {
  const old = 'Там, где поставщик вообще указывает сеть, у локальных тарифов ОАЭ это Du, а у тарифа на 1 ГБ на 7 дней — Etisalat; Etisalat указан и у части многострановых пакетов.';
  assert.equal(sentencesOf(old).length, 1);
  const p = run(one(old, [claim(old, 'local', ['Du', 'Etisalat'])]), 'uae');
  assert.ok(p.some((x) => /«Etisalat» не указан ни у одного тарифа в блок местных тарифов/.test(x)), p.join('\n'));
});

// Tanzania, 2026-11-12: catalogue 16c10e9a0 moved «Tanzania 1GB 7Days» from
// Airtel to tiGO, and the corpus test (before 2026-11-12) kept the SEO refresh red
// from 02:19 UTC until the sentence was rewritten (#235). Frozen so the case stays provable.
const TZ_FIX = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/network-claims-2026-11-12-tz.json'), 'utf8'));
const TZ_OLD = 'Линейка с подписью 3G — это 1 ГБ на 7 дней за {{price:g3_1}} и 20 ГБ на 30 дней за {{price:g3_20}}; по данным каталога это сеть Airtel.';
const tzBasis = (rows) => rows.map(([gb, days]) => ({ block: 'local', attrs: { data_gb: gb, validity_days: days } }));

test('negative control: the old Tanzania sentence (Airtel on 1 GB / 7 days too) fails (real data, frozen 2026-11-12)', () => {
  const p = run(one(TZ_OLD, [claim(TZ_OLD, 'local', ['Airtel'], { basis: tzBasis([[1, 7], [20, 30]]) })]), 'tanzania', TZ_FIX);
  assert.ok(p.some((x) => /«Tanzania 1GB 7Days» оператор «Airtel» не указан \(сейчас: tiGO\)/.test(x)), p.join('\n'));
});

test('on that catalogue the old Tanzania claim is a CATALOGUE problem (left out of the page), not an authoring one (the build goes on)', () => {
  const old = one(TZ_OLD, [claim(TZ_OLD, 'local', ['Airtel'], { basis: tzBasis([[1, 7], [20, 30]]) })]);
  const p = evaluateNetworkClaims(old, 'tanzania', { doc: TZ_FIX, lexicon: operatorLexicon(TZ_FIX.packages) });
  assert.ok(p.length > 0, 'premise: the move falsifies the claim');
  assert.deepEqual(p.filter((x) => x.kind === 'authoring'), []);
});

// 2026-12-04: the 09:00 catalogue moved «Tanzania 20GB 30Days» from Airtel to tiGO as well, so the
// «g3-line-airtel» claim fell on the last card it stood on. The page was rewritten to name no operator
// (the lines are told apart by the «Активация» row) and the claim went with it. Pinned: no operator
// claim, no operator named, the old sentence stays out — and the corpus check is clean on the frozen catalogue.
test('the rewritten Tanzania profile names no operator and holds on the catalogue that moved 1 GB / 7 days to tiGO', () => {
  const profile = JSON.parse(readFileSync(join(ROOT, 'seo/content-profiles/tanzania.json'), 'utf8'));
  assert.equal(profile.network_claims, undefined, 'an operator claim came back — check it on today\'s catalogue first');
  assert.ok(!JSON.stringify(profile).includes(TZ_OLD.slice(-40)), 'старая формулировка вернулась');
  assert.ok(!/Airtel|tiGO/.test(JSON.stringify([profile.title, profile.description, profile.h1, profile.lead, profile.intro, profile.why, profile.faq])), 'the page names an operator again');
  assert.deepEqual(checkNetworkClaims(profile, 'tanzania', { doc: TZ_FIX, lexicon: operatorLexicon(TZ_FIX.packages) }), []);
});
