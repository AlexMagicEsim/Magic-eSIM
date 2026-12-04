// The Google SEO pilot (approved 2026-10-12; docs: handoff 10-11 §5j).
//
// Five country pages — uae, egypt, georgia, uzbekistan, italy — get a commercial
// title and H1, a STATIC price block, Product + AggregateOffer, and a price FAQ.
// Five authored, indexed pages are the untouched CONTROL group the result is
// measured against in Search Console.
//
// What this pins:
//   - exactly the five pages carry the pilot; no other page has a price block or a
//     Product — the control group above all;
//   - every number the pilot prints is the catalogue's (assets/catalog.json via
//     countryOffers/countryFacts), so a bot refresh + the SEO-refresh rebuild moves
//     them, and nothing in a profile can state a price;
//   - the structured data says exactly what the page shows.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalogueDoc, countryFacts, countryOffers, coverageCodes, purchasablePrice, isDaily } from './catalogue-facts.mjs';
import { EDITORIAL_KEYS } from './content-profile.mjs';
import { COUNTRY_NAMES } from './country-names.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PILOT = ['uae', 'egypt', 'georgia', 'uzbekistan', 'italy'];
const CONTROL = ['cyprus', 'spain', 'usa', 'albania', 'kyrgyzstan'];
const DOC = loadCatalogueDoc(); // packages + the published layout
const PACKAGES = DOC.packages;
const ISO = Object.fromEntries(Object.entries(COUNTRY_NAMES).map(([iso, e]) => [e.slug, iso]));

const html = (slug) => readFileSync(join(ROOT, 'ru/esim', slug, 'index.html'), 'utf8');
const profile = (slug) => JSON.parse(readFileSync(join(ROOT, 'seo/content-profiles', `${slug}.json`), 'utf8'));
const graph = (h) => JSON.parse(h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
const money = (v) => Math.round(Number(v)).toLocaleString('ru-RU');
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('exactly the five pilot profiles carry seo_pilot', () => {
  const withPilot = readdirSync(join(ROOT, 'seo/content-profiles'))
    .filter((f) => f.endsWith('.json'))
    .filter((f) => JSON.parse(readFileSync(join(ROOT, 'seo/content-profiles', f), 'utf8')).seo_pilot)
    .map((f) => f.replace('.json', '')).sort();
  assert.deepEqual(withPilot, [...PILOT].sort());
});

test('no pilot string states a price, and no pilot profile keeps a hand-written title or description', () => {
  for (const slug of PILOT) {
    const p = profile(slug);
    for (const [k, v] of Object.entries(p.seo_pilot)) assert.doesNotMatch(v, /\d[\d\s ]*₽/, `${slug}: seo_pilot.${k}`);
    assert.equal(p.title, undefined, `${slug}: title`);
    assert.equal(p.description, undefined, `${slug}: description`);
  }
});

test('no other country page has a price block or a Product — the control group above all', () => {
  const pages = readdirSync(join(ROOT, 'ru/esim'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'ru/esim', d.name, 'index.html'))).map((d) => d.name);
  for (const slug of pages.filter((s) => !PILOT.includes(s))) {
    const h = html(slug);
    assert.doesNotMatch(h, /id="prices"/, slug);
    assert.doesNotMatch(h, /"@type":"Product"/, slug);
  }
  for (const slug of CONTROL) assert.ok(existsSync(join(ROOT, 'ru/esim', slug, 'index.html')), `control ${slug} exists`);
});

for (const slug of PILOT) {
  test(`${slug}: title, H1, canonical, description — commercial intent, catalogue floor`, () => {
    const h = html(slug); const p = profile(slug); const f = countryFacts(DOC, ISO[slug]);
    const title = h.match(/<title>([^<]*)<\/title>/)[1];
    assert.equal(title, `${p.seo_pilot.name} — тарифы и цены от ${money(f.min_price_rub)} ₽ | Magic eSIM`);
    assert.ok(title.length <= 70, `title ${title.length} chars`);
    // Since 2026-10-24 (experiment ended) the page has the common hero: H1 «eSIM для <genitive>»; the pilot's commercial headline is
    // kept WHOLE as the heading of the «about» block under the plans (seo/build-catalogue-pages.mjs aboutBlock).
    assert.match(text(h.match(/<h1>([\s\S]*?)<\/h1>/)[1]), /^eSIM для \S/);
    assert.equal(text(h.match(/<h2 id="aboutTitle">([\s\S]*?)<\/h2>/)[1]), p.h1);
    assert.match(p.h1, /^eSIM для /);
    assert.match(h, new RegExp(`<link rel="canonical" href="https://magicesim\\.store/ru/esim/${slug}/" />`));
    assert.match(h, /<meta name="robots" content="index, follow" \/>/);
    const desc = h.match(/<meta name="description" content="([^"]*)"/)[1];
    assert.ok(desc.startsWith(`${p.seo_pilot.name}: `) && desc.includes(`от ${money(f.min_price_rub)} ₽`), desc);
  });

  test(`${slug}: the static price block lists exactly the catalogue's local tariffs and ranges`, () => {
    const h = html(slug); const o = countryOffers(DOC, ISO[slug]);
    const block = h.match(/<section class="cp-sec prices" id="prices"[\s\S]*?<\/section>/)[0];
    const rows = [...block.matchAll(/<li>([^<]*) — <b>([^<]*) ₽<\/b><\/li>/g)].map((m) => `${m[1]}=${m[2]}`);
    assert.equal(rows.length, o.local.length);
    o.local.forEach((r, i) => assert.ok(rows[i].endsWith(`=${money(r.price)}`) && rows[i].startsWith(`${r.gb % 1 === 0 ? r.gb : r.gb.toFixed(1)} ГБ на ${r.days} `), `${rows[i]} vs ${JSON.stringify(r)}`));
    assert.match(text(block), new RegExp(`Всего тарифов с покрытием страны: ${o.all.count} , цены (от )?${money(o.all.min).replace(/\s/g, '\\s')}`));
    assert.ok(text(block).includes(`${money(o.all.max).replace(/\s/g, ' ')} ₽`), 'the highest price is printed');
  });

  test(`${slug}: Product/AggregateOffer says exactly what the block shows`, () => {
    const g = graph(html(slug)); const o = countryOffers(DOC, ISO[slug]);
    const prod = g.filter((x) => x['@type'] === 'Product');
    assert.equal(prod.length, 1);
    assert.deepEqual(
      { cur: prod[0].offers.priceCurrency, low: prod[0].offers.lowPrice, high: prod[0].offers.highPrice, n: prod[0].offers.offerCount },
      { cur: 'RUB', low: o.all.min, high: o.all.max, n: o.all.count });
    assert.equal(prod[0].name, profile(slug).seo_pilot.name);
    assert.equal(prod[0].offers.url, `https://magicesim.store/ru/esim/${slug}/#prices`);
  });

  test(`${slug}: the price question is in the visible FAQ and in FAQPage, with catalogue numbers`, () => {
    const h = html(slug); const p = profile(slug); const o = countryOffers(DOC, ISO[slug]);
    const faq = graph(h).find((x) => x['@type'] === 'FAQPage').mainEntity;
    const q = faq.find((x) => x.name === p.seo_pilot.price_question);
    assert.ok(q, 'in FAQPage');
    assert.ok(h.includes(`<summary>${p.seo_pilot.price_question}</summary>`), 'visible');
    if (o.local.length) assert.ok(q.acceptedAnswer.text.includes(money(o.localRange.min)), q.acceptedAnswer.text);
    if (o.daily.count) assert.ok(q.acceptedAnswer.text.includes(money(o.daily.min)), q.acceptedAnswer.text);
    // The visible FAQ and FAQPage stay one list.
    const visible = [...h.matchAll(/<summary>([^<]*)<\/summary>/g)].map((m) => m[1]);
    assert.deepEqual(visible, faq.map((x) => x.name.replaceAll('&', '&amp;').replaceAll('"', '&quot;')));
  });

  test(`${slug}: the angle heading and the related links are rendered`, () => {
    const h = html(slug); const p = profile(slug);
    assert.ok(h.includes(`<h2>${p.seo_pilot.angle}</h2>`), 'angle h2');
    for (const r of p.related || []) assert.ok(h.includes(`href="../${r}/"`), `related ${r}`);
  });
}

test('UAE: the Dubai intent is in the title, the about heading (the former H1), price heading and question', () => {
  const h = html('uae');
  assert.match(h.match(/<title>([^<]*)/)[1], /Дубая/);
  assert.match(h.match(/<h2 id="aboutTitle">([^<]*)/)[1], /Дубая/);
  assert.match(h, /<h2 id="pricesTitle">Сколько стоит eSIM в Дубае и ОАЭ<\/h2>/);
  assert.match(h, /<summary>Сколько стоит eSIM в Дубае\?<\/summary>/);
});

test('no rendered field of a pilot profile states a rouble amount — every price on these pages is the catalogue\'s', () => {
  // The owner had every hand-written price taken out of the five pilot pages
  // (2026-10-12): the UAE FAQ first, then Egypt, Georgia, Uzbekistan and Italy.
  // Concrete prices come only from the catalogue-built price block, title and
  // FAQ answer. editor_notes and other META keys are never rendered and may keep
  // their history.
  for (const slug of PILOT) {
    const p = profile(slug);
    const walk = (v, path) => {
      if (typeof v === 'string') assert.doesNotMatch(v, /\d[\d\s ]*(₽|руб)/, `${slug}${path}`);
      else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], `${path}.${k}`);
    };
    for (const k of EDITORIAL_KEYS) if (p[k] !== undefined) walk(p[k], `.${k}`);
  }
});

// The words that replaced the prices still state RELATIONS between prices and
// the SHAPE of each ladder. With the numbers gone, test-catalogue-sync no longer
// notices when one of them stops being true, so each one is pinned here: a
// catalogue move that breaks a sentence fails the SEO-refresh PR, and a person
// rewrites the sentence. Never loosen these to make a refresh pass.
const own = (iso) => PACKAGES.filter((p) => Number(p.price) > 0 && coverageCodes(p).join() === iso);
const vol = (iso) => own(iso).filter((p) => !isDaily(p));
const at = (iso, gb, days) => vol(iso).filter((p) => Number(p.data_gb) === gb && Number(p.validity_days) === days);
// The «Активация» value exactly as the card prints it — the storefront's one copy of the mapper.
const MAPPERS = readFileSync(join(ROOT, 'assets/country-tariffs.js'), 'utf8').match(/\/\* --- TARIFF DISPLAY MAPPERS[\s\S]*?END TARIFF DISPLAY MAPPERS -+ \*\//)[0];
const { tariffActivationLabel: activation } = new Function(`${MAPPERS}\nreturn { tariffActivationLabel };`)();
const cheapest = (rows) => Math.min(...rows.map(purchasablePrice));
const ladder = (iso) => {
  const by = new Map();
  for (const p of vol(iso)) by.set(Number(p.data_gb), Math.min(by.get(Number(p.data_gb)) ?? Infinity, purchasablePrice(p)));
  return [...by.entries()].sort((a, b) => a[0] - b[0]);
};
const term = (p, days) => Number((p.term_prices || []).find((t) => Number(t.days) === days)?.price);
const kbps = (s) => { const m = String(s).match(/([\d.]+)\s*(K|M)bps/i); return m ? Number(m[1]) * (/m/i.test(m[2]) ? 1000 : 1) : NaN; };

test('egypt: the ladder from 1 to 25 GB, the dense 7–10–12 GB steps and the price relations the copy states', () => {
  // Until 2026-10-25 the page's angle was «единственные местные 25 ГБ — и пропущенная десятка»: «Линейка идёт 3, 5, 7, 12,
  // 20 и 25 ГБ», no local 10 GB, the cheapest regional 10 GB dearer than the local 25 GB, and «Египет — единственная страна
  // с собственным тарифом на 25 ГБ». The new assortment (590 activated plans) put 1, 2 and 10 GB into the Egypt block and
  // single-country 25 GB plans onto other countries, so the copy was rewritten to the ladder itself and pinned here with the
  // same strength: the exact ladder, its bottom and top terms, the dense 7/10/12 GB steps and the gap 12 → 20 GB. The two
  // price relations of the old copy (12 → 20 GB the longest step by money, 20 → 25 GB a small extra) are still stated and
  // stay pinned unchanged.
  const l = ladder('EG');
  assert.deepEqual(l.map(([g]) => g), [1, 2, 3, 5, 7, 10, 12, 20, 25], '«Местная линейка идёт 1, 2, 3, 5, 7, 10, 12, 20 и 25 ГБ»');
  const days = (gb) => vol('EG').filter((p) => Number(p.data_gb) === gb).map((p) => Number(p.validity_days)).sort((a, b) => a - b);
  assert.ok(days(1).includes(7), '«С 1 ГБ на 7 дней» (lead: «от 1 ГБ на 7 дней»)');
  assert.deepEqual(days(25), [30], '«Местный тариф на 25 ГБ один, на 30 дней» (lead: «до 25 ГБ на 30 дней»)');
  assert.equal(at('EG', 25, 30).length, 1, 'one local 25 GB, 30 days');
  for (const gb of [7, 10, 12]) assert.deepEqual(days(gb), [30], `«7, 10 и 12 ГБ, все на 30 дней» — ${gb} GB`);
  assert.deepEqual(days(3), [15, 30], '«местный тариф на 3 ГБ продаётся на 15 и на 30 дней»');
  assert.ok(days(3).every((d) => d >= 15) && days(7).every((d) => d >= 15), '«3 или 7 ГБ … оба тарифа действуют дольше» недели-двух');
  assert.ok(!l.some(([g]) => g > 12 && g < 20), '«следующая местная ступень после 12 ГБ — сразу 20 ГБ»');
  assert.ok(!l.some(([g]) => g > 20 && g < 25), '25 GB is the top step and the only one above 20 GB («верхняя ступень местной линейки»)');
  assert.ok(PACKAGES.some((p) => Number(p.price) > 0 && !isDaily(p) && Number(p.data_gb) === 25 && coverageCodes(p).length === 1
    && coverageCodes(p)[0] !== 'EG'), '«Нет: однострановые тарифы на 25 ГБ есть и у других стран»');
  const steps = l.slice(1).map(([g, pr], i) => ({ from: l[i][0], to: g, d: pr - l[i][1] }));
  const max = steps.reduce((a, b) => (b.d > a.d ? b : a));
  assert.deepEqual([max.from, max.to], [12, 20], '12 → 20 GB is the longest step by money');
  assert.ok(steps.find((x) => x.from === 20).d < max.d / 2, '20 → 25 GB is a small extra');
  // Until 2026-12-04 why[1] said «У части местных тарифов в карточке перечислены операторы и стоит пометка 3G/4G/5G, у других
  // этих строк нет — даже на одном объёме: у 3 ГБ на 15 дней они есть, у 3 ГБ на 30 дней нет». The 09:00 catalogue of 2026-12-04
  // rewrote the provider's network field (3G/4G/5G → 5G) and the premise fell; the row of the other cards was never empty either
  // (they print «Сеть» from network_technologies). The paragraph now tells the two 3 GB cards apart by the «Активация» row, the
  // value the card prints (the real mapper below), on the same cards.
  assert.ok(at('EG', 3, 15).length && at('EG', 3, 15).every((p) => activation(p) === 'с первого подключения к сети'),
    '«у 3 ГБ на 15 дней в строке «Активация» стоит «с первого подключения к сети»»');
  assert.ok(at('EG', 3, 30).length && at('EG', 3, 30).every((p) => activation(p) === 'с первого использования интернета'),
    '«у 3 ГБ на 30 дней — «с первого использования интернета»»');
});

test('georgia: the daily pair — 3 GB/day not cheaper, cheaper per gigabyte at every term; the 3 GB twins', () => {
  const daily = own('GE').filter(isDaily);
  const pick = (gb, fup) => daily.filter((p) => Number(p.daily_gb) === gb && kbps(p.fup_policy) === fup);
  const [plain2] = pick(2, 512); const [fup3] = pick(3, 1000);
  assert.ok(plain2 && fup3, 'the two daily plans the copy compares');
  assert.ok(kbps(fup3.fup_policy) > kbps(plain2.fup_policy), 'the larger limit keeps the higher speed after it');
  // Until 2026-11-15 the copy said the two cost the same («Два посуточных тарифа стоят одинаково», «на 3, 5 и 10 дней …
  // столько же»). The 15:00 sync of 2026-11-15 raised Georgia 3GB/Day FUP1Mbps (3 days 1100 → 1150 ₽), every SEO refresh
  // went red on this test, and the copy now says what holds on the pages' catalogue (2026-11-14: equal at 3, 5, 10 days)
  // and on today's (3 GB dearer at every term): «не дешевле», and «гигабайт … на любой срок обходится дешевле».
  const days = (p) => (p.term_prices || []).map((t) => Number(t.days)).sort((a, b) => a - b);
  assert.deepEqual(days(fup3), days(plain2), '«на любой срок»: both are sold for the same terms');
  assert.ok(days(plain2).length >= 3, 'a ladder of terms');
  for (const d of days(plain2)) {
    assert.ok(term(fup3, d) >= term(plain2, d), `«не дешевле»: 3 GB/day ≥ 2 GB/day for ${d} days`);
    assert.ok(term(plain2, d) * 1.5 > term(fup3, d), `per gigabyte 3 GB/day is cheaper for ${d} days`);
  }
  const [t15] = at('GE', 3, 15); const [t30] = at('GE', 3, 30);
  assert.ok(t15 && t30, '3 GB is sold for 15 and for 30 days');
  assert.ok(purchasablePrice(t30) - purchasablePrice(t15) <= purchasablePrice(t15) * 0.2, '«небольшая доплата»');
  const l = ladder('GE');
  // «Самый доступный объёмный тариф в блоке «Тарифы для Грузии» — 1 ГБ на 7 дней» (since 2026-10-25).
  const [g1] = at('GE', 1, 7);
  assert.ok(g1, '1 GB / 7 days is sold in the Georgia block');
  assert.equal(cheapest(vol('GE')), purchasablePrice(g1), '1 GB / 7 days is the most affordable volume plan');
  assert.equal(l.at(-1)[0], 20, '20 GB is the top volume step');
  assert.ok(at('GE', 20, 30).length && at('GE', 5, 30).length && at('GE', 10, 30).length, '5, 10, 20 GB on 30 days');
});

test('uzbekistan: 1 GB lasts 7 days, the steps between it and 5 GB last 15, 5 and 10 GB last 30', () => {
  // Until 2026-10-25 the FAQ said «Нижняя ступень на 3 ГБ действует 15 дней». The new assortment put 1 GB / 7 days into the
  // Uzbekistan block, so the answer read «Нижняя ступень, 1 ГБ, действует 7 дней … Следующая, 3 ГБ, действует 15 дней …».
  // 2026-11-03: the auto-import added 2 GB / 15 days, so «следующая — 3 ГБ» went false; the answer now reads «Ступени на 15
  // дней по датам проходят, но запаса не оставляют» — pinned here: every step above the bottom and below 5 GB lasts 15 days,
  // there is at least one, and nothing in that range lasts longer (or the «запаса не оставляют» advice would be wrong).
  const l = ladder('UZ');
  assert.equal(l[0][0], 1, '1 GB is the bottom step');
  const days = (gb) => vol('UZ').filter((p) => Number(p.data_gb) === gb).map((p) => Number(p.validity_days));
  assert.deepEqual(days(1), [7], '«Нижняя ступень, 1 ГБ, действует 7 дней»');
  const between = l.map(([gb]) => gb).filter((gb) => gb > 1 && gb < 5);
  assert.ok(between.length >= 1, 'a step between the bottom and 5 GB exists');
  for (const gb of between) assert.deepEqual(days(gb), [15], `«Ступени на 15 дней» — ${gb} GB lasts 15 days`);
  assert.ok(at('UZ', 5, 30).length && at('UZ', 10, 30).length, '5 GB and 10 GB on 30 days');
});

test('italy: 10 GB over 5 GB costs less extra than the 5 GB itself', () => {
  const p5 = cheapest(at('IT', 5, 30)); const p10 = cheapest(at('IT', 10, 30));
  assert.ok(Number.isFinite(p5) && Number.isFinite(p10));
  assert.ok(p10 - p5 < p5, '«доплата меньше цены самого пятигигабайтного»');
});

test('guides link the pilot pages: activation-before-travel → uae, egypt; payment-rubles → italy, georgia, uzbekistan', () => {
  const a = readFileSync(join(ROOT, 'ru/esim/activation-before-travel/index.html'), 'utf8');
  const r = readFileSync(join(ROOT, 'ru/esim/payment-rubles/index.html'), 'utf8');
  for (const s of ['uae', 'egypt']) assert.ok(a.includes(`href="/ru/esim/${s}/"`), s);
  for (const s of ['italy', 'georgia', 'uzbekistan']) assert.ok(r.includes(`href="/ru/esim/${s}/"`), s);
  assert.ok(r.includes('<span>eSIM для Узбекистана</span>'), 'genitive from seo/countries.mjs');
});
