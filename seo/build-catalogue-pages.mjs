#!/usr/bin/env node
// Generates a factual /esim/<slug>/ page for every country the CATALOGUE
// supports and that has no hand-written page.
//
// TWO RULES DECIDE EVERYTHING HERE
//
//   1. Hand-written pages are never touched. Twenty-six countries carry real
//      editorial copy — why the country needs an eSIM, what to expect at the
//      airport, six answered questions. Replacing that with a template would
//      be a regression dressed up as coverage.
//
//   2. Nothing is invented. This template states what the catalogue knows:
//      how many tariffs, which volumes, what they cost, whether they are local
//      or regional. There are no travel tips, no claims about coverage quality,
//      no "best time to visit". Where a fact is unknown, the page says nothing
//      rather than guessing.
//
// Tariffs themselves are hydrated at runtime by assets/country-tariffs.js from
// the same API, so a price on a page can never be staler than the catalogue.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { WHY_ITEM_DEFAULT, WHY_ITEM_CAVEAT, STEP_DEFAULT, STEP_CAVEAT, ACTIVATION_AT_INSTALL } from './install-caveat.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCached } from './catalogue-source.mjs';
import { loadProfile } from './content-profile.mjs';
import { CLIENT_SNIPPET } from './intel/attribution.mjs';
import { ALL as EDITORIAL, SITE } from './countries.mjs';
import { stampUrl } from './asset-version.mjs';
import { headIcons } from './head-icons.mjs';
import { ruHeader, RU_FOOTER, RU_FONT_PRELOAD, RU_POPULAR_ALL } from './ru-chrome.mjs';
import { SELLER_REF } from './seller-entity.mjs';
import { BLOCK_ICON } from './site-chrome.mjs';
import { RU_CHECKOUT_MODAL } from './ru-checkout-markup.mjs';
import { COUNTRY_NAMES } from './country-names.mjs';
import { createRequire } from 'node:module';
import { isDaily, countryOffers, shownBlocks } from './catalogue-facts.mjs';
import { EXPERIMENT_ENDED } from './frozen-pages.mjs'; // the experiment's ten have the common structure since that date // live catalogue numbers (stage C) skip the SEO pilot / control
import { renderAuthored, readRawProfile, loadPublishedCatalogue } from './page-claims.mjs';
import { buildDictionaryGen } from './build-country-dictionary.mjs';
import { ALIASES, REGIONS } from './destination-aliases.mjs';
import { ruAlternates, enSwitchPath } from './indexing.mjs'; // I18N-09: the hreflang cluster of a Russian page with indexed twins
import { ruRegionSets, ruRegionPage, indexable } from './ru-regions.mjs'; // P2-3: /ru/esim/europe/
import { EUROPE_CODES } from './regions.mjs';

// The daily block's own heading, from the module that renders it — so the FAQ
// can name the block the reader actually sees instead of a copy that drifts.
const { BLOCK_TITLE: DAILY_BLOCK_TITLE } = createRequire(import.meta.url)('../assets/daily-plan-copy.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const METRIKA = readFileSync(join(ROOT, 'ru/esim/thailand/index.html'), 'utf8')
  .match(/<!-- Yandex\.Metrika counter -->[\s\S]*?<\/script>\n(?=\n|  <!-- Structured data -->)/)[0];

const { countries } = loadCached();
const editorialSlugs = new Set(EDITORIAL.map((c) => c.slug));

// The genitive the cards' own headings use («Тарифы для Таиланда»): data, not a rule.
const GEN = buildDictionaryGen();

const money = (v) => (v === null || v === undefined ? null : Math.round(Number(v)).toLocaleString('ru-RU'));
const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100; const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
};

// Neighbours by name, purely so every page has outgoing links and none is
// orphaned. Not a claim that the countries are related.
function relatedFor(profile, all) {
  const want = profile && Array.isArray(profile.related) ? profile.related : null;
  if (!want || !want.length) return null;
  const bySlug = new Map(all.map((c) => [c.slug, c]));
  const missing = want.filter((slug) => !bySlug.has(slug));
  if (missing.length) throw new Error(`related указывает на страны без страницы: ${missing.join(', ')}`);
  return want.map((slug) => bySlug.get(slug)).slice(0, 5);
}

function nearby(country, all) {
  const i = all.findIndex((c) => c.iso === country.iso);
  const out = [];
  for (const step of [-3, -2, -1, 1, 2, 3]) {
    const n = all[i + step];
    if (n) out.push(n);
  }
  return out.slice(0, 5);
}

// One optional step linking /esim/dual-sim-sms/, rendered ONLY where the page
// itself discusses the second line — the home number, bank SMS, whether a local
// number is needed. Until 2026-09-01 that guide was linked from three country
// pages out of 203, while compatibility, activation-before-travel and
// not-working were linked from 196 each — and it was simultaneously the guide
// that ~15 country-page answers restated. The most duplicated guide was the
// least linked one.
//
// The sentence comes from the profile, so the anchor and the wording differ per
// page: one fixed sentence on eighteen pages would be the mechanical link block
// this is meant to avoid. `{link}` is the only markup a profile may emit;
// everything around it is escaped as usual.
function dualSimNote(p) {
  const note = p && p.dual_sim_note;
  if (!note) return '';
  if (typeof note.text !== 'string' || typeof note.anchor !== 'string' || !note.anchor.trim()) {
    throw new Error('dual_sim_note: text и anchor должны быть непустыми строками');
  }
  const parts = note.text.split('{link}');
  // EXACTLY one. `split` on two placeholders silently dropped everything after
  // the second, so a sentence could lose half of itself with no error at all.
  if (parts.length !== 2) {
    throw new Error(`dual_sim_note.text: нужен ровно один {link}, найдено ${parts.length - 1}`);
  }
  const [before, after] = parts;
  // Leading newline, not a trailing one: a page WITHOUT a note must come out
  // byte-identical to before this field existed. The first attempt left an empty
  // line on all 198 pages, which moved every lastmod in the sitemap — a
  // whitespace change announcing itself to crawlers as 198 edits.
  // A paragraph AFTER the list, not a fifth <li>. The four steps are imperatives
  // in a numbered sequence; this is a declarative aside, and numbering it «5.»
  // turned a remark into an instruction. Leading newline keeps pages without a
  // note byte-identical.
  return `\n        <p class="howto-note">${esc(before)}<a href="/ru/esim/dual-sim-sms/">${esc(note.anchor)}</a>${esc(after)}</p>`;
}

/**
 * Where the local block sits on the RENDERED page. country-tariffs.js inserts
 * «Трафик на каждый день» before the local block whenever the country has a
 * daily card, so «первым блоком» was false on every page with daily plans —
 * 188 of 195, in the visible FAQ and in FAQPage structured data. And «ниже»
 * pointed down from an FAQ that sits under the whole grid. Name the block,
 * not a direction. seo/test-faq-block-position.mjs holds both against the
 * renderer's own daily-card rule.
 */
function localBlockWhere(c) {
  // Every page follows the EN order (local → regional → daily) — since 2026-10-24 the former SEO-experiment pages too: the local
  // block is first wherever the page has one.
  return `Они показаны первым блоком на этой странице.`;
}

/**
 * What the country page renders, for the two template answers that used to say
 * the same thing on every page whatever the catalogue held: «вы выбираете, на
 * сколько дней» (false where a daily plan has a FIXED term), «дневной лимит
 * обновляется каждые сутки» (a reset no daily plan of 103 such pages confirms),
 * and «срок отсчитывается с момента подключения к сети» (false where a plan on
 * the page starts «после установки eSIM»). Same filter chain as countryFacts —
 * the packages the page actually shows. seo/test-faq-template-claims.mjs holds
 * every page to it.
 */
// The published layout every authored reference is resolved on (seo/plan-ref.mjs).
let CATALOGUE_DOC;
try { CATALOGUE_DOC = loadPublishedCatalogue(); } catch (e) { console.error(`ОШИБКА: ${e.message}`); process.exit(1); }

// P2-3: the coverage sets of /ru/esim/europe/ (seo/ru-regions.mjs), from the same published layout as the pages. The
// European countries whose own page offers one of them link to it from their regional block — not the SEO pilot's
// pages (their template is frozen), and not when the region page carries no plan (it is noindex then).
const EUROPE_SETS = ruRegionSets(CATALOGUE_DOC, countries, 'europe');
const EUROPE_LINKED = indexable(EUROPE_SETS)
  ? new Set(EUROPE_SETS.flatMap((s) => s.shown_on).filter((iso) => EUROPE_CODES.includes(iso)))
  : new Set();
// The cards the page shows — the published layout (seo/catalogue-facts.mjs shownBlocks), the one view every
// generated number on a country page is computed from.
function shownOn(iso) {
  const b = shownBlocks(CATALOGUE_DOC, iso);
  return [...b.local, ...b.regional, ...b.daily];
}
function dailyTerms(iso) {
  const daily = shownOn(iso).filter(isDaily);
  const perDay = daily.filter((p) => String(p.daily_term_mode) === 'PER_DAY');
  // term_prices, not sellable_days: it is what the card's buy buttons are made of.
  const days = perDay.flatMap((p) => (Array.isArray(p.term_prices) ? p.term_prices : [])).map((t) => Number(t.days)).filter((n) => n > 0);
  return { perDay: perDay.length, fixed: daily.length - perDay.length, minDays: days.length ? Math.min(...days) : null };
}
// Lower-cased and trimmed, as country-tariffs.js reads it.
const startsOnInstall = (iso) => shownOn(iso).some((p) => ACTIVATION_AT_INSTALL.includes(String(p.activation_policy || '').trim().toLowerCase()));

function dailyAnswer(c) {
  const t = dailyTerms(c.iso);
  const head = `Да, сейчас таких ${c.daily_count}. У них платится не объём, а срок`;
  const from = t.minDays ? ` — от ${t.minDays} ${plural(t.minDays, 'дня', 'дней', 'дней')}` : '';
  const tail = 'Суточный объём трафика и цена указаны в карточке каждого тарифа.';
  if (t.perDay && !t.fixed) return `${head}: вы выбираете, на сколько дней нужен интернет${from}. ${tail}`;
  if (t.fixed && !t.perDay) return `${head}, и он фиксирован — указан в карточке тарифа. ${tail}`;
  return `${head}: у части тарифов его выбирают${from}, у части он фиксирован. ${tail}`;
}

function installAnswer(c) {
  const row = 'в строке «Начало срока» окна «Покрытие и условия»';
  return startsOnInstall(c.iso)
    ? `Сначала посмотрите, что написано в карточке тарифа ${row}. Если там написано не «после установки eSIM», eSIM можно установить заранее, дома по Wi-Fi: после оплаты QR-код приходит на почту. Если написано «после установки eSIM», срок пойдёт от установки — такой профиль ставят уже в поездке или непосредственно перед ней.`
    : `eSIM можно установить заранее, дома по Wi-Fi: после оплаты QR-код приходит на почту. С какого момента идёт срок тарифа, указано в карточке — ${row}.`;
}

function faq(c) {
  // Every answer is derived from the catalogue row. A question the data cannot
  // answer is not asked.
  const items = [];
  const volumes = c.volumes.filter((v) => v > 0);
  const volumeText = volumes.length
    ? volumes.map((v) => `${v % 1 === 0 ? v : v.toFixed(1)} ГБ`).join(', ')
    : null;

  if (c.local_count > 0) {
    items.push({
      q: `${c.nameRu} — есть ли локальные тарифы?`,
      a: `Да. Сейчас доступно ${c.local_count} ${plural(c.local_count, 'локальный тариф', 'локальных тарифа', 'локальных тарифов')} `
        + `именно для этой страны. ${localBlockWhere(c)}`,
    });
  } else {
    // The old text asserted «Доступны региональные тарифы… они показаны ниже»
    // whenever there were no local ones — an `else` that assumed the regional
    // block could not also be empty. On four pages it could, and the claim went
    // out in the visible FAQ AND in FAQPage structured data: a machine-readable
    // statement that tariffs are shown below an empty grid. Answer what is
    // actually true instead of what is usually true.
    items.push({
      q: `${c.nameRu} — есть ли локальные тарифы?`,
      a: c.regional_count > 0
        ? `Локальных тарифов для этой страны сейчас нет. Доступны региональные тарифы, покрытие которых включает эту страну — они показаны на этой странице в блоке региональных тарифов.`
        : c.daily_count > 0
          ? `Локальных и региональных тарифов для этой страны сейчас нет. Доступны тарифы с оплатой за день — они показаны на этой странице в блоке «${DAILY_BLOCK_TITLE}».`
          : `Тарифов с покрытием этой страны сейчас нет. Посмотрите другие направления в каталоге.`,
    });
  }
  if (c.regional_count > 0) {
    items.push({
      q: `Что такое региональные тарифы?`,
      a: `Это тарифы, покрытие которых включает несколько стран, в том числе эту. `
        + `Сейчас таких ${c.regional_count}. Они подходят, если поездка захватывает не одну страну; полный список стран покрытия указан в карточке каждого тарифа.`,
    });
  }
  if (volumeText) {
    items.push({
      q: `${c.nameRu} — какие объёмы трафика доступны?`,
      a: `Сейчас доступны тарифы на ${volumeText}. Точный срок действия указан в карточке каждого тарифа.`,
    });
  }
  if (c.daily_count > 0) {
    items.push({
      q: `${c.nameRu} — есть ли тарифы с оплатой за день?`,
      a: dailyAnswer(c),
    });
  }
  if (c.min_price_rub !== null) {
    items.push({
      q: `${c.nameRu} — сколько стоит eSIM?`,
      a: `Цены начинаются от ${money(c.min_price_rub)} ₽. Оплата в рублях российской картой или через СБП; актуальная цена каждого тарифа показана на этой странице.`,
      // The same words for the visible FAQ, with the floor marked for
      // assets/catalog-numbers.js (it follows the live catalogue, and the whole
      // sentence hides when the shown catalogue is stale). FAQPage keeps `a`.
      aHtml: `<span data-cat-floor>Цены начинаются от <span data-cat="floor">${money(c.min_price_rub)} ₽</span>.</span> Оплата в рублях российской картой или через СБП; актуальная цена каждого тарифа показана на этой странице.`,
    });
  }
  items.push({
    q: `Когда устанавливать eSIM?`,
    a: installAnswer(c),
  });
  items.push({
    q: `Останется ли российский номер?`,
    a: `Да. eSIM добавляется второй линией и не заменяет физическую SIM — российский номер остаётся в телефоне и работает отдельно.`,
  });
  return items;
}

/**
 * The Google SEO pilot (approved 2026-10-12; handoff 10-11 §5j) — five pages
 * whose profile carries `seo_pilot`. Every other page is built exactly as before:
 * nothing below runs without that key.
 *
 * The profile supplies WORDS only. Every number — the «от N ₽» in the title, the
 * counts in the description, the static price rows, the AggregateOffer — is
 * computed here from assets/catalog.json through countryOffers(), the same chain
 * as countryFacts(). The counts are asserted equal, so the static block, the hero,
 * the FAQ and the live grid describe one set of tariffs. When the bot refreshes
 * the catalogue, the existing SEO-refresh PR rebuilds these pages like any other.
 */
const PILOT_TEXT_KEYS = ['name', 'angle', 'description_tail', 'price_heading', 'price_question'];
const gb = (v) => `${v % 1 === 0 ? v : v.toFixed(1)} ГБ`;
const days = (d) => `${d} ${plural(d, 'день', 'дня', 'дней')}`;

function seoPilot(c, p) {
  const sp = p && p.seo_pilot;
  if (!sp) return null;
  for (const k of PILOT_TEXT_KEYS) {
    if (typeof sp[k] !== 'string' || !sp[k].trim()) throw new Error(`${c.slug}: seo_pilot.${k} — нужна непустая строка`);
    // Words only: a price typed into a profile is exactly the second source of
    // prices this pilot must not have.
    if (/\d[\d\s ]*₽/.test(sp[k])) throw new Error(`${c.slug}: seo_pilot.${k} содержит цену — цены считает генератор`);
  }
  if (p.title || p.description) throw new Error(`${c.slug}: при seo_pilot title и description собирает генератор — уберите их из профиля`);
  const o = countryOffers(CATALOGUE_DOC, c.iso);
  if (o.local.length !== c.local_count || o.regional.count !== c.regional_count || o.daily.count !== c.daily_count
    || o.all.count !== c.total_count || o.all.min !== c.min_price_rub) {
    throw new Error(`${c.slug}: countryOffers разошёлся с countryFacts — статический блок описал бы другой набор тарифов`);
  }
  if (!o.all.count || o.all.min === null) throw new Error(`${c.slug}: seo_pilot на странице без тарифов`);

  const title = `${sp.name} — тарифы и цены от ${money(o.all.min)} ₽ | Magic eSIM`;
  const counts = [
    c.local_count ? `${c.local_count} ${plural(c.local_count, 'локальный тариф', 'локальных тарифа', 'локальных тарифов')}` : null,
    c.regional_count ? `${c.regional_count} ${plural(c.regional_count, 'региональный', 'региональных', 'региональных')}` : null,
    c.daily_count ? `${c.daily_count} ${plural(c.daily_count, 'тариф', 'тарифа', 'тарифов')} с оплатой за день` : null,
  ].filter(Boolean);
  const countsText = counts.length > 1 ? `${counts.slice(0, -1).join(', ')} и ${counts.at(-1)}` : counts[0];
  const desc = `${sp.name}: ${countsText}, от ${money(o.all.min)} ₽. ${sp.description_tail}`;

  const range = (r) => (r.min === r.max ? `${money(r.min)} ₽` : `от ${money(r.min)} до ${money(r.max)} ₽`);
  const cards = [];
  if (o.local.length) {
    cards.push(`<div class="help-card"><h3>Локальные тарифы: ${esc(c.nameRu)}</h3><ul class="why-list">`
      + o.local.map((r) => `<li>${gb(r.gb)} на ${days(r.days)} — <b>${money(r.price)} ₽</b></li>`).join('')
      + '</ul></div>');
  }
  if (o.daily.count) {
    cards.push(`<div class="help-card"><h3>${esc(DAILY_BLOCK_TITLE)}</h3><p>${o.daily.count} ${plural(o.daily.count, 'тариф', 'тарифа', 'тарифов')}, ${range(o.daily)}. `
      + 'Срок и суточный объём каждого указаны в его карточке.</p></div>');
  }
  if (o.regional.count) {
    cards.push(`<div class="help-card"><h3>Региональные тарифы</h3><p>${o.regional.count} ${plural(o.regional.count, 'тариф', 'тарифа', 'тарифов')} с покрытием этой и других стран, ${range(o.regional)}. `
      + 'Список стран — в карточке каждого тарифа.</p></div>');
  }
  const section = `<section class="cp-sec prices" id="prices" aria-labelledby="pricesTitle">
    <h2 id="pricesTitle">${esc(sp.price_heading)}</h2>
    <p class="note">Всего тарифов с покрытием страны: <b>${o.all.count}</b>, цены ${range(o.all)}. Цена тарифа здесь — самая низкая сумма, за которую его можно купить. Это тот же каталог, что и в карточках выше: выбрать и оплатить тариф можно <a href="#tariffs">в его карточке</a>.</p>
    <div class="help-grid">${cards.join('')}</div>
  </section>`;

  const parts = [
    o.local.length ? `локальные тарифы — ${range(o.localRange)} (${o.local.length} ${plural(o.local.length, 'тариф', 'тарифа', 'тарифов')}, ${gb(o.local[0].gb)}–${gb(o.local.at(-1).gb)})` : null,
    o.daily.count ? `тарифы с оплатой за день — ${range(o.daily)}` : null,
    o.regional.count ? `региональные — ${range(o.regional)}` : null,
  ].filter(Boolean);
  const priceFaq = {
    q: sp.price_question,
    a: `${parts.join('; ').replace(/^./, (s) => s.toUpperCase())}. Это самая низкая сумма покупки каждого тарифа; полный список — в разделе «${sp.price_heading}» на этой странице. Оплата в рублях российской картой или через СБП.`,
  };

  const product = {
    '@type': 'Product',
    name: sp.name,
    description: desc,
    url: `${SITE}/ru/esim/${c.slug}/`,
    image: `${SITE}/assets/magic-esim-logo.png`,
    brand: { '@type': 'Brand', name: 'Magic eSIM' },
    // Exactly the numbers the price section prints: the count, the lowest and
    // the highest purchasable price of the tariffs shown for this country.
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: 'RUB',
      lowPrice: o.all.min,
      highPrice: o.all.max,
      offerCount: o.all.count,
      availability: 'https://schema.org/InStock',
      url: `${SITE}/ru/esim/${c.slug}/#prices`,
      // Who sells it: the one seller entity (seo/seller-entity.mjs).
      seller: SELLER_REF,
    },
  };
  return { sp, title, desc, section, priceFaq, product };
}

// The facts line with every number marked for assets/catalog-numbers.js. Same
// words and numbers as the frozen form; a segment hides when its live count is 0.
/* The plans request, started in <head> on a page OUTSIDE the SEO experiment —
 * before the deferred scripts download and run (they held it back to
 * DOMContentLoaded: ~1 s on a desktop, 1.6–3.8 s on a phone). assets/magic-net.js
 * moves up here on these pages (before the stylesheets, so it does not wait for
 * them) and stays the ONE place the API's address lives: the request is built
 * from MagicNet.ENDPOINTS[0] — the very request assets/catalog-loader.js would
 * make (same path, same headers). The loader TAKES it instead of making its
 * own, so there is still one request. Its rejection is observed here so an early
 * failure is not an «unhandled rejection» before the loader runs.
 * Since 2026-11-03 it asks for THIS page's country only (`?country=XX`, the
 * backend's same objects narrowed — ~2.4 KB, not the whole catalogue) and says
 * so (`country`), so the loader takes it only on the page it was made for.
 * seo/test-catalog-early-request.mjs pins all of it. */
const earlyCatalogueRequest = (iso) => `  <script src="${stampUrl('/assets/magic-net.js')}"></script>
  <script>window.__magicCatalogEarly=(function(){try{var N=window.MagicNet,b=N&&N.ENDPOINTS&&N.ENDPOINTS[0]&&N.ENDPOINTS[0].base;if(!b||typeof fetch!=='function'||typeof AbortController==='undefined')return null;var ac=new AbortController(),t=Date.now(),r=fetch(b+'/api/v1/retail/packages?country=${iso}&t='+t,{signal:ac.signal,headers:{Accept:'application/json'},credentials:'omit'});r.catch(function(){});return{ac:ac,country:'${iso}',startedAt:t,response:r,used:false};}catch(e){return null;}})();</script>
`;

function factsLive(c) {
  return `${c.local_count > 0 ? `<span data-cat-seg="local">Локальных тарифов: <b data-cat="local">${c.local_count}</b>. </span>` : ''}`
    + `${c.regional_count > 0 ? `<span data-cat-seg="regional">Региональных: <b data-cat="regional">${c.regional_count}</b>. </span>` : ''}`
    + `${c.daily_count > 0 ? `<span data-cat-seg="daily">С оплатой за день: <b data-cat="daily">${c.daily_count}</b>. </span>` : ''}`
    + `${c.min_price_rub !== null ? `<span data-cat-floor>Цены от <b data-cat="floor">${money(c.min_price_rub)} ₽</b>.</span>` : ''}`;
}

/* The first screen of a page OUTSIDE the SEO experiment: the EN country page's
 * structure (/destinations/<slug>/) — a short H1 and one line under it, then the plans.
 * The line is the facts line (counts and «Цены от N ₽», live — stage C). The
 * authored headline, lead and intro move whole to «aboutBlock» under the plans. */
function enHero(c) {
  return `      <div class="cp-title">
        <img class="cp-flag" src="/assets/flags/${c.iso.toLowerCase()}.svg" alt="" width="72" height="54">
        <div>
          <h1>eSIM для ${esc(GEN[c.iso])}</h1>
          <p class="facts">
          ${factsLive(c)}
          </p>
        </div>
      </div>`;
}
// The SEO experiment's ten keep their first screen byte for byte.
function frozenHero(c, p) {
  const live = false;
  return `      <div class="cp-title">
        <img class="cp-flag" src="/assets/flags/${c.iso.toLowerCase()}.svg" alt="" width="72" height="54">
        <h1>${esc(p.h1 || `${c.nameRu} — eSIM для поездки`)}</h1>
      </div>
      <div class="cp-text">
        <p class="lead">${esc(p.lead || `${c.nameRu}. Мобильный интернет в поездке: eSIM устанавливается заранее по QR-коду, оплата в рублях российской картой или через СБП. Российская SIM остаётся в телефоне.`)}</p>
        ${Array.isArray(p.intro) ? p.intro.filter(Boolean).map((t) => `<p class="intro">${esc(t)}</p>`).join('\n        ') : ''}
        <p class="facts">
          ${live ? factsLive(c) : `${c.local_count > 0 ? `Локальных тарифов: <b>${c.local_count}</b>. ` : ''}${c.regional_count > 0 ? `Региональных: <b>${c.regional_count}</b>. ` : ''}${c.daily_count > 0 ? `С оплатой за день: <b>${c.daily_count}</b>. ` : ''}${c.min_price_rub !== null ? `Цены от <b>${money(c.min_price_rub)} ₽</b>.` : ''}`}${c.renders_nothing ? 'Тарифов с покрытием этой страны сейчас нет.' : ''}
        </p>
      </div>`;
}

/* Under the plans, on a page outside the SEO experiment: the authored headline
 * (the H1 until the EN structure) as this section's H2, then the lead and the
 * intro paragraphs — word for word, nothing dropped. A template page gets its
 * template headline and lead here. */
function aboutBlock(c, p) {
  const intro = Array.isArray(p.intro) ? p.intro.filter(Boolean) : [];
  return `<section class="cp-sec about" aria-labelledby="aboutTitle">
    <h2 id="aboutTitle">${esc(p.h1 || `${c.nameRu} — eSIM для поездки`)}</h2>
    <p class="lead">${esc(p.lead || `${c.nameRu}. Мобильный интернет в поездке: eSIM устанавливается заранее по QR-коду, оплата в рублях российской картой или через СБП. Российская SIM остаётся в телефоне.`)}</p>${intro.map((t) => `\n    <p class="intro">${esc(t)}</p>`).join('')}
  </section>

  `;
}

function page(c, all, profile) {
  // EVERY RU country page has the English reference's structure (owner, 2026-10-24): hero «eSIM для …» + facts line, block order
  // local → regional → daily, skeleton, live numbers; the authored headline / lead / intro move WHOLE into the «about» block under
  // the plans (#97). The former SEO-experiment pages included — the experiment ended 2026-10-24 (seo/frozen-pages.mjs
  // EXPERIMENT_ENDED); their pilot content stays: title, description, JSON-LD, the static price block, the price FAQ.
  const live = true;
  // The plan CARDS are B1 on every page (owner, 2026-10-24, variant «Б»): data-cards="compact" no longer depends on the SEO
  // experiment. The pilot / control pages keep everything else of theirs — hero, titles, descriptions, block order, no live
  // numbers — so the pilot and control groups stay apart; both groups changed card design on 2026-10-24
  // (seo/frozen-pages.mjs CARDS_B1_SINCE): never pool their results across that date without a separate analysis.
  // A profile may only ADD prose. Every number below still comes from the
  // catalogue, and the merge cannot reach any of them.
  const p = profile || {};
  const pilot = seoPilot(c, p);
  // Nominative everywhere. Russian wants the genitive after "для", and a
  // rules-based declension of 202 names is wrong for the indeclinable ones
  // (Перу, Монако, Гаити) and for the irregular fleeting vowels. A profile may
  // override any of these with a properly declined sentence.
  const title = pilot ? pilot.title : p.title || `${c.nameRu} — eSIM с оплатой рублями | Magic eSIM`;
  // Daily plans are COUNTED, and counted as their own number.
  //
  // They are half the catalogue and the page renders them in a block of their
  // own, with its own counter. Folding them into the local/regional figures
  // would put a number in the description that disagrees with the number the
  // grid prints two screens down — which is the defect this whole pass exists
  // to remove, reintroduced in a new place.
  const dailyPhrase = c.daily_count
    ? ` и ${c.daily_count} ${plural(c.daily_count, 'тариф', 'тарифа', 'тарифов')} с оплатой за день`
    : '';
  // Four countries render nothing at all: every package covering them is dropped
  // by the runtime's own filters. Saying "0 региональных тарифов" would be
  // technically true and useless; saying nothing about tariffs is honest.
  const desc = pilot ? pilot.desc : p.description ? p.description : c.renders_nothing
    ? `${c.nameRu} — eSIM Magic eSIM: тарифов с покрытием этой страны сейчас нет. Посмотрите другие направления — оплата рублями, QR-код на почту.`
    : c.local_count > 0
    ? `${c.nameRu} — eSIM: ${c.local_count} ${plural(c.local_count, 'локальный тариф', 'локальных тарифа', 'локальных тарифов')}`
      + (c.regional_count ? `, ${c.regional_count} ${plural(c.regional_count, 'региональный', 'региональных', 'региональных')}` : '')
      + dailyPhrase
      + `${c.min_price_rub !== null ? `, от ${money(c.min_price_rub)} ₽` : ''}. Оплата рублями, QR-код на почту.`
    : `${c.nameRu} — eSIM: ${c.regional_count} ${plural(c.regional_count, 'региональный тариф', 'региональных тарифа', 'региональных тарифов')} с покрытием этой страны`
      + dailyPhrase
      + `${c.min_price_rub !== null ? `, от ${money(c.min_price_rub)} ₽` : ''}. Оплата рублями, QR-код на почту.`;

  // An editorial "why" block replaces nothing factual — it is added above the
  // generic one only when a person wrote it.
  const whyBlock = Array.isArray(p.why) && p.why.length
    ? `<section class="cp-sec why"><h2>${pilot ? esc(pilot.sp.angle) : `Почему eSIM: ${esc(c.nameRu)}`}</h2><div class="help-grid why-cards">`
      + p.why.filter((w) => w && w.h && w.p).map((w) =>
        `<div class="help-card why-card"><span class="ico" aria-hidden="true">${esc(w.icon || '')}</span><h3>${esc(w.h)}</h3><p>${esc(w.p)}</p></div>`).join('')
      + '</div></section>'
    : '';

  // Editorial questions come first when a person wrote them; the factual ones
  // remain, because they are the answers the catalogue can guarantee.
  //
  // But not all of them. The catalogue questions are the same five questions on
  // two hundred pages with different numbers substituted in — which is exactly
  // the pattern that makes a corpus read as generated. On a page that already
  // carries its own FAQ, only the two that state country-specific counts are
  // kept; the rest is repetition wearing a country's name.
  const own = Array.isArray(p.faq) ? p.faq.filter((f) => f && f.q && f.a) : [];
  const generated = faq(c);
  const items = [...own, ...(own.length >= 4 ? generated.slice(0, 2) : generated), ...(pilot ? [pilot.priceFaq] : [])];
  // A profile may name its own neighbours. nearby() is alphabetical adjacency —
  // its own comment says it is not a claim that the countries are related — and
  // that is right for pages nobody curated. But six pages migrated from the
  // legacy generator DID carry hand-picked links, and taking the default
  // silently turned «Кипр → Греция, Турция, Египет» into «Кипр → Канада, Кения,
  // Киргизия», and «Бразилия → Мексика, США» into «Бонэйр, Ботсвана, Бруней».
  const links = relatedFor(p, all) || nearby(c, all);
  const url = `${SITE}/ru/esim/${c.slug}/`;

  const jsonld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Главная', item: `${SITE}/ru/` },
          { '@type': 'ListItem', position: 2, name: 'Страны', item: `${SITE}/ru/esim/` },
          // Matches the visible breadcrumb, which shows the country name
          // alone. A crumb that disagrees with the page is the one thing
          // structured data must never do.
          { '@type': 'ListItem', position: 3, name: c.nameRu, item: url },
        ],
      },
      {
        '@type': 'WebPage',
        name: title,
        url,
        description: desc,
        inLanguage: 'ru',
        isPartOf: { '@type': 'WebSite', name: 'Magic eSIM', url: `${SITE}/ru/` },
        // The pilot pages point at the one seller entity declared on the home
        // page (seo/seller-entity.mjs); every other page keeps its inline
        // Organization unchanged (owner, 2026-10-14: pilot only).
        publisher: pilot ? SELLER_REF : {
          '@type': 'Organization',
          name: 'Magic eSIM',
          url: `${SITE}/`,
          logo: `${SITE}/assets/magic-esim-logo.png`,
        },
      },
      ...(pilot ? [pilot.product] : []),
      // Only the FAQ that is actually rendered below.
      {
        '@type': 'FAQPage',
        mainEntity: items.map((f) => ({
          '@type': 'Question', name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}" />
  <link rel="canonical" href="${url}" />
${ruAlternates(url)}  <meta name="robots" content="index, follow" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${url}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:image" content="${SITE}/assets/magic-esim-logo.png" />
  <meta property="og:locale" content="ru_RU" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(desc)}" />
  <meta name="twitter:image" content="${SITE}/assets/magic-esim-logo.png" />
${headIcons('  ')}
${RU_FONT_PRELOAD.replace(/^/gm, '  ')}
${live ? earlyCatalogueRequest(c.iso) : ''}  <link rel="stylesheet" href="${stampUrl('/assets/site.css')}" />
  <link rel="stylesheet" href="${stampUrl('/assets/page-country.css')}" />
  <link rel="stylesheet" href="${stampUrl('/assets/ru.css')}" />
  <!-- Прогреваем ПЕРВУЮ дорогу, а не запасную. assets/magic-net.js ходит
       сначала на Render (97.6% успеха, p50 422ms) и лишь затем на шлюз
       (48.4%, p50 1983ms) — подсказка на шлюз грела сокет, который в
       подавляющем большинстве загрузок не используется, а тот, что
       используется, приходилось открывать с нуля. -->
  <link rel="preconnect" href="https://esim-backend-3wmu.onrender.com" crossorigin />
${METRIKA}
  <!-- Structured data -->
  <script type="application/ld+json">${JSON.stringify(jsonld)}</script>
</head>
<body data-country-iso="${c.iso}" data-country-name="${esc(c.nameRu)}">
${ruHeader({ animatedLogo: live, en: enSwitchPath(url) })}

<main class="cp">
  <section class="cp-hero">
    <div class="wrap">
      <nav class="crumbs" aria-label="Хлебные крошки"><a href="/ru/">Главная</a> › <a href="/ru/esim/">Страны</a> › <span aria-current="page">${esc(c.nameRu)}</span></nav>
${live ? enHero(c) : frozenHero(c, p)}
      <div class="cp-hero-foot">
        <ul class="cp-facts">
          <li>Оплата в рублях</li>
          <li>Установка по QR-коду</li>
        </ul>
        <a class="cp-change" href="/ru/esim/">Выбрать другое направление</a>
      </div>
    </div>
  </section>

  <div class="wrap cp-body">
  <!-- Переходы к блокам тарифов. Порядок — как у блоков на странице: дневные,
       локальные, региональные. assets/country-tariffs.js показывает ссылку,
       только если её блок не пуст, и пишет в неё число тарифов. -->
  <nav class="cp-jump" aria-label="Типы тарифов" hidden>
${live ? `    <a href="#localBlock" hidden><span>${esc(c.nameRu)}</span> <span class="n"></span></a>
    <a href="#regionalBlock" hidden><span>Региональные</span> <span class="n"></span></a>
    <a href="#dailyBlock" hidden><span>На каждый день</span> <span class="n"></span></a>` : `    <a href="#dailyBlock" hidden><span>На каждый день</span> <span class="n"></span></a>
    <a href="#localBlock" hidden><span>${esc(c.nameRu)}</span> <span class="n"></span></a>
    <a href="#regionalBlock" hidden><span>Региональные</span> <span class="n"></span></a>`}
  </nav>

  <!-- data-country-page — это то, по чему country-tariffs.js понимает, какую
       страну грузить (pageCountryCode() ищет именно этот атрибут). Без него
       загрузка тихо выходит на первой строке, сетка остаётся пустой, а на
       экране навсегда висит «Загружаем тарифы…». data-country-iso на <body>
       эту роль не выполняет. -->
  <section class="packages" id="tariffs" data-country-page="${c.iso}" data-cards="compact">
    <div id="packagesStatus" class="packages-status note" role="status" aria-live="polite">Загружаем тарифы…</div>
${live ? `    <div class="cp-skeleton" aria-hidden="true">
      <div class="sk"></div><div class="sk"></div><div class="sk"></div><div class="sk"></div><div class="sk"></div><div class="sk"></div>
    </div>
` : ''}
    <!-- Набор id ниже — это контракт с assets/country-tariffs.js, а не
         оформление. renderCountrySplit() обращается к localCount, localEmpty и
         regionalCount напрямую, без проверки на null: если их нет, функция
         падает на первом же обращении, исключение съедается общим catch, и
         страница остаётся с пустой сеткой без единого сообщения. Именно так
         190 страниц уехали в продакшн без тарифов. -->
    <section id="localBlock" class="block plan-block plan-block-local packages-block">
      <div class="blk-head">
        <span class="blk-ico">${BLOCK_ICON.local}</span>
        <div>
          <h2><span id="localHead">Локальные тарифы: ${esc(c.nameRu)}</span> <span class="count" id="localCount"></span></h2>
          <p class="note">Тарифы, рассчитанные именно на эту страну.</p>
        </div>
      </div>
      <div id="localEmpty" class="block-empty note" hidden>Локальных тарифов для этой страны нет — ниже региональные, покрытие которых её включает.</div>
      <div id="localGrid" class="grid plan-grid packages-grid"></div>
    </section>

    <section id="regionalBlock" class="block plan-block plan-block-regional packages-block">
      <div class="blk-head">
        <span class="blk-ico">${BLOCK_ICON.regional}</span>
        <div>
          <h2><span id="regionalHead">Региональные тарифы с покрытием этой страны</span> <span class="count" id="regionalCount"></span></h2>
          <p class="note">Покрытие включает несколько стран — подходит, если поездка не ограничена одной.${EUROPE_LINKED.has(c.iso) && !(profile && profile.seo_pilot) ? ' <a href="/ru/esim/europe/">Региональные тарифы для поездки по Европе</a>.' : ''}</p>
        </div>
      </div>
      <div id="regionalGrid" class="grid plan-grid packages-grid"></div>
    </section>
${live ? `
    <!-- The EN order: «На каждый день» LAST. assets/country-tariffs.js
         ensureDailyBlock() takes this section instead of inserting its own
         before the local block (which is what the SEO-experiment pages get). -->
    <section id="dailyBlock" class="block plan-block plan-block-daily tariff-block" hidden>
      <div class="blk-head">
        <span class="blk-ico">${BLOCK_ICON.daily}</span>
        <div>
          <h2><span id="dailyHead"></span> <span class="count" id="dailyCount"></span></h2>
          <p class="note">Объём трафика на каждый день поездки.</p>
        </div>
      </div>
      <div id="dailyGrid" class="grid plan-grid packages-grid"></div>
    </section>
` : ''}
    <div id="packagesGrid" class="packages-grid"></div>
  </section>

  <!-- Карточка тарифа рендерит кнопку «Покрытие и условия», а её обработчик
       выходит на первой строке, если оверлея нет. Без этого блока кнопка на
       странице есть, но не делает ничего. -->
  <div id="coverageModal" class="cov-overlay" hidden>
    <div class="cov-modal" role="dialog" aria-modal="true" aria-labelledby="covTitle">
      <button type="button" class="cov-close" id="coverageClose" aria-label="Закрыть">×</button>
      <h3 id="covTitle">Покрытие и условия</h3>
      <p class="cov-sub" id="covPlan">—</p>
      <div class="cov-rows">
        <div class="cov-row"><span class="k">Объём трафика</span><span class="v" id="covData">—</span></div>
        <div class="cov-row"><span class="k">Срок действия</span><span class="v" id="covDays">—</span></div>
        <div class="cov-row"><span class="k">Начало срока</span><span class="v" id="covStart">—</span></div>
        <div class="cov-row"><span class="k">Сеть</span><span class="v" id="covSpeed">—</span></div>
        <div class="cov-row"><span class="k">Пополнение</span><span class="v" id="covTopup">—</span></div>
        <div class="cov-row" id="covHotspotRow" hidden><span class="k">Раздача интернета</span><span class="v" id="covHotspot">—</span></div>
        <div class="cov-row" id="covNoteRow" hidden><span class="k">Скорость</span><span class="v" id="covNote">—</span></div>
        <div class="cov-row" id="covFupRow" hidden><span class="k">После лимита</span><span class="v" id="covFup">—</span></div>
      </div>
      <div class="cov-countries" id="covCountriesWrap" hidden>
        <div class="k">Страны покрытия</div>
        <div class="v" id="covCountries">—</div>
      </div>
    </div>
  </div>

  <!-- The checkout — the landing's own window (seo/ru-checkout-markup.mjs) and
       its own code (assets/ru-checkout.js): «Купить» on a card opens it here. -->
${RU_CHECKOUT_MODAL}

  ${pilot ? `${pilot.section}

  ` : ''}${live ? aboutBlock(c, p) : ''}${whyBlock}

  <section class="cp-help" aria-labelledby="cpHelpTitle">
    <h2 id="cpHelpTitle">Перед покупкой</h2>
    <div class="help-grid">
      <div class="help-card why">
        <h3>Что даёт eSIM</h3>
        <ul class="why-list">
          <li>${startsOnInstall(c.iso) ? WHY_ITEM_CAVEAT : WHY_ITEM_DEFAULT}</li>
          <li><b>Оплата в рублях.</b> Российская карта или СБП, без поиска обменника и местного салона связи.</li>
          <li><b>Российский номер остаётся.</b> eSIM работает второй линией и не заменяет физическую SIM.</li>
        </ul>
      </div>
      <div class="help-card compat">
        <h3>Совместимость</h3>
        <p>eSIM работает на телефонах с поддержкой eSIM, не заблокированных под оператора. Проверить свою модель: <a href="/ru/esim/compatibility/">список совместимых устройств</a>, инструкции для <a href="/ru/iphone.html">iPhone</a> и <a href="/ru/android.html">Android</a>.</p>
      </div>
      <div class="help-card howto">
        <h3>Как подключить</h3>
        <ol class="howto-list">
          <li>Выберите тариф на этой странице и оплатите — <a href="/ru/esim/payment-rubles/">российской банковской картой или через СБП</a>.</li>
          <li>QR-код придёт на почту сразу после оплаты.</li>
          <li>${startsOnInstall(c.iso) ? STEP_CAVEAT : STEP_DEFAULT}</li>
          <li>По прилёте включите передачу данных на линии eSIM. Не заработало — <a href="/ru/esim/not-working/">что проверить</a>.</li>
        </ol>${dualSimNote(p)}
      </div>
    </div>
  </section>

  <section class="cp-sec faq" id="faq">
    <h2>Вопросы о eSIM: ${esc(c.nameRu)}</h2>
    ${items.map((f) => `<details class="faq-item"><summary>${esc(f.q)}</summary><p>${live && f.aHtml ? f.aHtml : esc(f.a)}</p></details>`).join('\n    ')}
  </section>

  <section class="cp-sec related">
    <h2>Другие направления</h2>
    <div class="ru-tiles">
${links.map((r) => `      <a class="ru-tile" href="../${r.slug}/"><img class="flag" src="/assets/flags/${r.iso.toLowerCase()}.svg" alt="" width="36" height="27"><span>${esc(r.nameRu)}</span></a>`).join('\n')}
    </div>
    <p class="ru-more"><a class="btn btn-ghost btn-sm" href="../">Все направления</a></p>
  </section>
  </div>
</main>

${RU_FOOTER}

  <!-- One network strategy for every storefront page (Render first, the
       gateway second). The checkout sends the order through it, and the
       catalogue loader takes its endpoint list from it. -->
${live ? '' : `  <script src="${stampUrl('/assets/magic-net.js')}"></script>\n`}  <script src="${stampUrl('/assets/assortment-view.js')}" defer></script>
  <script src="${stampUrl('/assets/catalog-loader.js')}" defer></script>
  <!-- The one copy of what a daily tariff card may say. Loaded before
       country-tariffs.js, which reads it; absolute so the depth of the page
       does not matter. -->
  <script src="${stampUrl('/assets/daily-plan-copy.js')}" defer></script>
${live ? `  <!-- Keeps the generated counts and «от N ₽» equal to the catalogue the grid
       shows; hides the floor when that catalogue is stale (stage C). Before
       country-tariffs.js, so it listens before the first render. -->
  <script src="${stampUrl('/assets/catalog-numbers.js')}" defer></script>
` : ''}  <script src="${stampUrl('/assets/country-tariffs.js')}" defer></script>
  <!-- After country-tariffs.js, which declares the names the checkout relies on;
       defer keeps document order. -->
  <script src="${stampUrl('/assets/ru-checkout.js')}" defer></script>
${CLIENT_SNIPPET}
</body>
</html>
`;
}

/* The home's destination search (assets/ru-home.js) reads this list: the
 * countries that have a page here, with the Russian name to show and the
 * English one to match a query typed in Latin. Static on purpose, as on /en/:
 * the home reads no catalogue. Written from the same list as the pages, so a
 * search result can never lead to a page that does not exist. */
export function ruDestinationsJs(list) {
  const rows = list.map((c) => {
    const entry = COUNTRY_NAMES[c.iso] || {};
    if (!/^[a-z0-9-]+$/.test(c.slug)) throw new Error(`${c.slug} is not a safe path segment`);
    if (!/^[A-Z]{2}$/.test(c.iso)) throw new Error(`${c.slug}: bad ISO ${c.iso}`);
    return { iso: c.iso, slug: c.slug, name: c.nameRu, en: entry.en || '', aliases: ALIASES[c.iso] || [] };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    .map((c) => `  { iso: ${JSON.stringify(c.iso)}, slug: ${JSON.stringify(c.slug)}, name: ${JSON.stringify(c.name)}, en: ${JSON.stringify(c.en)}${c.aliases.length ? `, aliases: ${JSON.stringify(c.aliases)}` : ''} },`)
    .join('\n');
  // A region lists only countries that have a page; a country that loses its
  // page leaves its region here at the next build.
  const has = new Set(list.map((c) => c.iso));
  const popular = RU_POPULAR_ALL.map((p) => p.iso).filter((iso) => has.has(iso)).slice(0, 8);
  const regions = REGIONS.map((r) => ({ key: r.key, label: r.label, names: r.names, countries: (r.countries.length ? r.countries : popular).filter((iso) => has.has(iso)) }))
    .map((r) => `  ${JSON.stringify(r)},`).join('\n');
  return `/* GENERATED by seo/build-catalogue-pages.mjs — do not edit by hand.
 * The destinations that have a Russian page (/ru/esim/<slug>/), for the
 * destination search on the home and on /esim/ (assets/ru-search.js). Static
 * on purpose: the search reads no catalogue. aliases / regions / popular come
 * from seo/destination-aliases.mjs and seo/ru-chrome.mjs. */
window.MagicRuDestinations = [
${rows}
];
window.MagicRuRegions = [
${regions}
];
window.MagicRuPopular = ${JSON.stringify(popular)};
`;
}
writeFileSync(join(ROOT, 'assets/ru-destinations.js'), ruDestinationsJs(countries));

let written = 0; let skipped = 0; let withProfile = 0; let replaced = 0;
const allWarnings = [];
const suppressed = [];
for (const c of countries) {
  const { profile: profileText, warnings } = loadProfile(c.slug);
  allWarnings.push(...warnings);
  // {{price:<name>}} → the catalogue amount; a sentence whose card is gone or
  // whose relation the catalogue now makes false is left out (seo/page-claims.mjs).
  // An AUTHORING error stops the build, like any other false page.
  const { profile, problems: tokenProblems, suppressed: left } = renderAuthored(c.slug, { text: profileText, raw: profileText ? readRawProfile(c.slug) : null, doc: CATALOGUE_DOC });
  if (tokenProblems.length) {
    console.error(`ОШИБКА: авторский текст /esim/${c.slug}/:\n  ${tokenProblems.join('\n  ')}`);
    process.exit(1);
  }
  suppressed.push(...left);
  // The hand-written pages were protected because a generated page would have
  // been worse than them. Once a country has a reviewed profile that is no
  // longer true: the profile went through research, fact-checking against the
  // catalogue and a corpus-wide duplication check, and the page it produces is
  // the audited one. Without a profile the protection still stands.
  // Until 2026-09-01 this skipped an editorial slug with no profile, leaving the
  // page to build-country-pages.mjs — a second generator build-all.mjs never
  // called, writing from a second copy of the text in seo/countries.mjs. Six
  // pages lived there, outside every editorial gate, and their source had
  // already drifted from the HTML it produced. All six are profiles now and
  // that generator is deleted: there is exactly ONE way a country page comes
  // into existence. If this fires again, someone has started a second path.
  if (editorialSlugs.has(c.slug) && !profile) {
    console.error(`ОШИБКА: у ${c.slug} есть редакционная запись в seo/countries.mjs, но нет профиля в seo/content-profiles/. Второго пути генерации страниц больше нет — заведите профиль.`);
    process.exit(1);
  }
  if (editorialSlugs.has(c.slug)) replaced++;
  if (profile) withProfile++;
  const dir = join(ROOT, 'ru/esim', c.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), page(c, countries, profile));
  written++;
}
// P2-3: the Russian region page, from the sets computed above (seo/ru-regions.mjs).
{
  const dir = join(ROOT, 'ru/esim/europe');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), ruRegionPage('europe', { sets: EUROPE_SETS, pages: countries, chrome: {
    site: SITE, header: ruHeader({ en: enSwitchPath('/ru/esim/europe/') }), footer: RU_FOOTER,
    fontPreload: RU_FONT_PRELOAD.replace(/^/gm, '  '), headIcons: headIcons('  '), stamp: stampUrl, metrika: METRIKA,
    updated: CATALOGUE_DOC.generated_at || loadCached().fetched_at,
  } }));
  console.log(`/ru/esim/europe/: ${EUROPE_SETS.length} вариантов покрытия, ${indexable(EUROPE_SETS) ? 'index' : 'noindex'}, ссылка со страниц стран: ${[...EUROPE_LINKED].length}`);
}

// What the catalogue left out of the authored pages — state, not a log: the
// refresh PR shows it, a person rewrites each sentence (seo/page-claims.mjs).
writeFileSync(join(ROOT, 'seo/suppressed-claims.json'), `${JSON.stringify({
  note: 'Generated by seo/build-catalogue-pages.mjs — never edit. Authored sentences NOT on the page because the catalogue no longer supports them; rewrite each in its profile.',
  entries: suppressed,
}, null, 2)}\n`);
if (suppressed.length) {
  console.error(`\nНЕ ОПУБЛИКОВАНО (каталог больше не подтверждает — перепишите фразы): ${suppressed.length}`);
  for (const x of suppressed) console.error(`  /esim/${x.slug}/ ${x.unit} · ${x.source}/${x.id}: ${x.reason}`);
}
if (allWarnings.length) {
  console.error('\nПРОФИЛИ:');
  for (const w of allWarnings) console.error(`  ${w}`);
}
console.log(`С авторским профилем: ${withProfile}`);
console.log(`Сгенерировано: ${written} страниц; пропущено (есть авторский текст): ${skipped}`);
if (replaced) console.log(`Заменено профилем поверх старой авторской страницы: ${replaced}`);
console.log(`Всего страниц стран: ${written + skipped}`);
