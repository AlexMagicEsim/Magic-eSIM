#!/usr/bin/env node
// SEO Reviewer — the gate between "written" and "published".
//
// It asks three questions a human reviewer would ask, and it asks them the way
// a machine can: exhaustively, on every page, every time.
//
//   1. Is every fact in the prose actually in the catalogue?
//      Every number carrying a unit — ГБ, ₽, дней, стран, тарифов — is pulled
//      out of the editorial text and matched against that country's fact
//      sheet. A number that is not there was invented, and invented numbers
//      are the one failure mode this whole pipeline exists to prevent. A page
//      that says "от 350 ₽" when the catalogue says 400 is worse than a page
//      that says nothing.
//
//   2. Does the page read as its own page?
//      Shared openings, cloned FAQ, corpus-wide similarity. Handled by
//      content-quality.mjs, surfaced here.
//
//   3. Is it structurally publishable?
//      Meta lengths, an H1 that is not the title, enough FAQ to be worth
//      marking up, no catalogue keys smuggled into the profile.
//
// Exit code is 1 if any page in scope fails, so this can gate a build.
//
//   node seo/content-review.mjs                все профили
//   node seo/content-review.mjs thailand japan

import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { INSTALL_CAVEAT_TEXT, STEP_CAVEAT } from './install-caveat.mjs';
import { join } from 'node:path';
import { PROFILE_DIR, EDITORIAL_KEYS } from './content-profile.mjs';
import { loadSheets, activationLabel } from './fact-sheet.mjs';
import { loadCatalogue, loadCatalogueDoc, shownBlocks, coverageCodes, purchasablePrice, isRussia, isRestricted, isGlobal } from './catalogue-facts.mjs';
import { scoreProfile, corpusEntry, BANNED_PHRASES } from './content-quality.mjs';
import { checkNetworkClaims, networksByBlock, loadCatalogDoc as loadNetworkDoc } from './network-claims.mjs';
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const { sheets } = loadSheets();

const TEXT_KEYS = ['lead', 'intro', 'why', 'faq', 'title', 'description', 'h1', 'dual_sim_note', 'seo_pilot'];

/** Every string a reader will actually see, flattened. */
function proseOf(profile) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const k of TEXT_KEYS) if (profile[k] !== undefined) walk(profile[k]);
  return out;
}

// A claim is a number plus the thing it counts. Bare numbers are ignored on
// purpose — "2 недели", "5 минут", "24/7" are not catalogue facts and policing
// them would make the check unusable.
//
// Volumes and prices are checked ALWAYS: there is no innocent reason for a
// gigabyte figure or a rouble figure to appear in editorial prose unless it
// came from the catalogue, and those are the two that cost a customer money
// when they are wrong.
//
// Days, countries and tariff counts are checked only in a sentence that is
// talking about the catalogue. "поездка на 14 дней" is a trip, not a validity
// period, and a checker that cannot tell them apart gets switched off.
const STRICT_PATTERNS = [
  { unit: 'ГБ', re: /(\d+(?:[.,]\d+)?)\s*(?:гб|gb|гигабайт\w*)/gi },
  { unit: '₽',  re: /(\d[\d\s ]*)\s*(?:₽|руб\w*)/gi },
];
const CONTEXTUAL_PATTERNS = [
  { unit: 'дней',    re: /(\d+)\s*(?:дн\w*|сут\w*)/gi },
  { unit: 'стран',   re: /(\d+)\s*стран\w*/gi },
  { unit: 'тарифов', re: /(\d+)\s*(?:тариф\w*|пакет\w*|план\w*)/gi },
];
const CATALOGUE_CONTEXT = /тариф|пакет|план|действ|срок|покрыва|включ|каталог/i;

const sentences = (text) => String(text).split(/(?<=[.!?…])\s+/);

function allowedValues(sheet) {
  const gb = new Set(sheet.volumes_gb);
  // A daily plan's allowance is in ГБ too — a different unit from a volume
  // plan's total, but a real catalogue figure and one a page must be able to name.
  for (const g of sheet.daily_gb || []) gb.add(g);
  // Every price a customer of this country can actually pay. `offers` holds one
  // price per volume, and all dailies share the 0 ГБ bucket, so on its own it
  // blessed exactly one daily price per country and reported every honest
  // comparison between two daily plans as invented. The «от N ₽» rule below is
  // what keeps this from being a loosening.
  const rub = new Set(sheet.all_purchasable_prices || sheet.offers.map((o) => o.price_rub));
  rub.add(sheet.min_price_rub); rub.add(sheet.max_price_rub);
  const days = new Set(sheet.offers.map((o) => o.validity_days).filter((d) => d !== null));
  // Ladder terms are real purchase lengths — 3, 5, 7, 10, 15, 30 — and a page
  // must be able to name them. `offers` only carries a volume plan's validity.
  for (const d of sheet.term_days || []) days.add(d);
  // And every volume card's own validity — `offers` keeps one card per volume.
  for (const d of sheet.validity_days_all || []) days.add(d);
  if (sheet.validity_days_min !== null) { days.add(sheet.validity_days_min); days.add(sheet.validity_days_max); }
  const countries = new Set([sheet.regional_reach_max]);
  // The page's own block counts (and the total): «6 локальных», «5 посуточных», «17 тарифов».
  const counts = new Set([sheet.local_count, sheet.regional_count, sheet.daily_count, sheet.total_count].filter((n) => Number.isFinite(n)));
  return { 'ГБ': gb, '₽': rub, 'дней': days, 'стран': countries, 'тарифов': counts };
}

export function checkFacts(profile, sheet) {
  const allowed = allowedValues(sheet);
  const problems = [];
  const scan = (text, patterns) => {
    for (const { unit, re } of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        const value = Number(String(m[1]).replace(/[\s ]/g, '').replace(',', '.'));
        if (!Number.isFinite(value)) continue;
        if (!allowed[unit].has(value)) {
          problems.push(`факт вне каталога: «${m[0].trim()}» — в каталоге таких ${unit} нет`);
        }
      }
    }
  };
  for (const text of proseOf(profile)) {
    scan(text, STRICT_PATTERNS);
    for (const sentence of sentences(text)) {
      if (CATALOGUE_CONTEXT.test(sentence)) scan(sentence, CONTEXTUAL_PATTERNS);
    }
    // "от N ₽" is a promise about the FLOOR, not just a number that exists.
    // The header of this file has claimed this check since it was written —
    // «a page that says "от 350 ₽" when the catalogue says 400 is worse than a
    // page that says nothing» — but membership in a set was all it ever did, so
    // quoting any real price after «от» passed. Now the floor is the floor.
    // NOT \bот — JavaScript's \b is ASCII-only, so there is no word boundary
    // between a space and a Cyrillic «о» and the rule matched nothing at all.
    for (const m of String(text).matchAll(/(?:^|[\s(«,—-])от\s+(\d[\d\s ]*)\s*(?:₽|руб\w*)/gi)) {
      const value = Number(String(m[1]).replace(/[\s ]/g, ''));
      // A floor of the country, of its volume plans, or of its daily plans.
      // «объёмы от 450 ₽, дневные — от 350 ₽» is a MORE precise sentence than
      // one number, and demanding the country floor everywhere would punish it.
      const floors = [sheet.min_price_rub, sheet.min_volume_price_rub, sheet.min_daily_price_rub]
        .filter((n) => Number.isFinite(n));
      if (Number.isFinite(value) && !floors.includes(value)) {
        problems.push(`«${m[0].trim()}» — не пол каталога: страна ${sheet.min_price_rub} ₽, объёмные ${sheet.min_volume_price_rub} ₽, посуточные ${sheet.min_daily_price_rub} ₽`);
      }
    }
  }
  return [...new Set(problems)];
}

// Claims about how a daily plan behaves after its daily limit. The provider
// publishes a speed and nothing else: whether the allowance resets and whether
// traffic keeps flowing are separate flags, false for all but a few dozen
// packages. assets/daily-plan-copy.js refuses to complete that sentence on a
// product card, and it is enforced there by a test — but the editorial prose had
// no such rule, and on 2026-09-01 four WAVE 2 drafts asserted a nightly reset for
// countries where not one package confirms it.
const RESET_CLAIMS = /сгора[\wа-яёА-ЯЁ]*|обновля[\wа-яёА-ЯЁ]*\s+кажд|не\s+накаплива[\wа-яёА-ЯЁ]*|переносит[\wа-яёА-ЯЁ]*\s+на\s+(?:завтра|следующ)|кажд[\wа-яёА-ЯЁ]*\s+утр[\wа-яёА-ЯЁ]*\s+(?:выда|дад|появ)|в\s+полночь|до\s+полуночи/gi;
const CONTINUE_CLAIMS = /продолжа[\wа-яёА-ЯЁ]*\s+работать\s+на\s+(?:сниженн|урезанн|пониженн)|не\s+выключа[\wа-яёА-ЯЁ]*\s*,?\s*(?:а|и)\s+продолжа|интернет\s+продолжа[\wа-яёА-ЯЁ]*/gi;

export function checkDailyBehaviour(profile, sheet) {
  const problems = [];
  for (const text of proseOf(profile)) {
    if (!sheet.daily_reset_confirmed) {
      for (const m of String(text).matchAll(RESET_CLAIMS)) {
        problems.push(`утверждение о суточном сбросе: «${m[0]}» — каталог его не подтверждает ни для одного тарифа этой страны`);
      }
    }
    if (!sheet.daily_throttle_continues) {
      for (const m of String(text).matchAll(CONTINUE_CLAIMS)) {
        problems.push(`утверждение, что трафик продолжается после лимита: «${m[0]}» — поставщик публикует только скорость`);
      }
    }
  }
  return [...new Set(problems)];
}

// Attribution, not existence. Every finding of the 2026-09-01 review was of this
// shape: a number that exists, attached to the wrong package or the wrong scope.
// These three fields are where it kept happening.
const SPEED_RE = /\b(?:[2-5]G(?:\/[2-5]G)*)\b/g;
const THROTTLE_RE = /(\d+(?:[.,]\d+)?)\s*(Кбит\/с|Мбит\/с)/gi;
// Matched against what the CARD prints (sheet.activation_labels), not against
// raw policy values: «unknown» is the commonest value in the catalogue and the
// renderer maps it to «с первого подключения к сети». Checking raw values made
// this rule call a true Georgia sentence invented.
const ACTIVATION_PHRASES = [
  ['после установки', 'после установки eSIM'],
  ['с первого подключения', 'с первого подключения к сети'],
  ['с первого использования', 'с первого использования интернета'],
];

export function checkAttribution(profile, sheet) {
  const problems = [];
  const speeds = sheet.speeds || [];
  const fups = (sheet.fup_policies || []).map((x) => x.toLowerCase().replace(/\s+/g, ''));
  const acts = sheet.activation_policies || [];
  const labels = sheet.activation_labels || [];
  for (const text of proseOf(profile)) {
    const t = String(text);
    // Generations, not the literal string: «5G» is a fair shorthand when a
    // package's speed reads «3G/4G/5G», and must be refused when every package
    // in the country reads «3G/4G». A compound must also exist as written.
    const gens = new Set(speeds.flatMap((x) => x.split('/')));
    for (const m of t.matchAll(SPEED_RE)) {
      if (!speeds.length) continue;
      const parts = m[0].split('/');
      const missing = parts.filter((g) => !gens.has(g));
      if (missing.length) {
        problems.push(`сеть «${m[0]}» — у тарифов этой страны указаны только: ${speeds.join(', ')}`);
      } else if (parts.length > 1 && !speeds.includes(m[0])) {
        problems.push(`сеть «${m[0]}» — такой комбинации у тарифов этой страны нет: ${speeds.join(', ')}`);
      }
    }
    for (const m of t.matchAll(THROTTLE_RE)) {
      const unit = m[2].toLowerCase().startsWith('к') ? 'kbps' : 'mbps';
      const want = `${String(m[1]).replace(',', '.')}${unit}`;
      if (fups.length && !fups.includes(want)) {
        problems.push(`ограничение «${m[0]}» — в каталоге у этой страны: ${(sheet.fup_policies || []).join(', ') || 'нет'}`);
      }
    }
    for (const [phrase, label] of ACTIVATION_PHRASES) {
      if (t.includes(phrase) && labels.length && !labels.includes(label)) {
        problems.push(`активация «${phrase}…» — карточки этой страны печатают: ${labels.join('; ')}`);
      }
    }
  }
  return [...new Set(problems)];
}

// A claim about ONE named package family, checked against that family.
//
// checkAttribution asks whether ANY card of the country prints a phrase. That
// is right for «у большинства тарифов…» and blind to «у пакета «Китай, Корея,
// Япония» срок идёт с первого подключения к сети»: on 2026-09-25 all three of
// that family's packages moved to «с первого использования интернета», other
// Korean cards still print the old phrase, and the stale sentence stayed live
// with the check green.
//
// A family is what the CARD calls it. These titles are a port of the named
// branches of publicPackageName() in assets/country-tariffs.js, matched on the
// provider's name exactly as that function matches it, in the same order
// (first hit wins — «europe and usa» must be tested before «europe »).
// test-profile-catalogue.mjs runs the real publicPackageName over every package
// in the catalogue and asserts it lands in the same family. Daily plans in the same
// countries carry different provider names («China mainland & Japan & South
// Korea 1GB/Day») and different card titles, so they are not in the family —
// which is also why this cannot be done by coverage alone.
//
// The rule fires only when ONE sentence carries both a «quoted» family title
// and an activation phrase. No quote, no family, no claim to check.
export const FAMILY_TITLES = [
  { title: 'Азия Плюс', match: (n) => n.includes('vietnam plus') },
  { title: 'Латинская Америка', match: (n) => n.includes('latam') || n.includes('latin america') },
  { title: 'Китай, Гонконг, Макао и Тайвань', match: (n) => n.includes('greater china') && n.includes('taiwan') },
  { title: 'Китай, Корея и Япония', match: (n) => n.includes('china korea japan') },
  { title: 'США, Канада, Великобритания, Австралия и Новая Зеландия', match: (n) => n.startsWith('us ca uk au nz') },
  { title: 'Сингапур, Малайзия и Таиланд', match: (n) => n.includes('singapore malaysia and thailand') },
  { title: 'Европа и США', match: (n) => n.includes('europe and usa') },
  { title: 'Европа Unlimited', match: (n) => n.includes('euconnect unlimited') },
  { title: 'Европа + звонки', match: (n) => n.includes('eu ') && n.includes('unlimited calls') },
  { title: 'Европа', match: (n) => n.includes('europe ') },
  { title: 'Испания и Португалия', match: (n) => n.includes('spain and portugal') },
  { title: 'Греция, Кипр и Турция', match: (n) => n.includes('greece cyprus turkey') },
  { title: 'Азия и Океания', match: (n) => n.includes('apac') },
];
export const familyKey = (s) => String(s).toLowerCase().replace(/ё/g, 'е')
  .replace(/\d+(?:[.,]\d+)?\s*(?:gb|гб|мб|mb|дн[а-яё]*)/gi, ' ').replace(/(?:^|[\s,])и(?=[\s,]|$)/g, ',')
  .split(/[\s,]+/).filter(Boolean).sort().join(' ');
const FAMILY_BY_KEY = new Map(FAMILY_TITLES.map((f) => [familyKey(f.title), f]));

let familyLabelsCache = null;
/** title → iso → the activation labels its cards print. Built once. */
function familyLabels() {
  if (familyLabelsCache) return familyLabelsCache;
  const out = new Map();
  // The cards each page SHOWS (the published layout, seo/catalogue-facts.mjs shownBlocks) — a sentence
  // about a family on /esim/<iso>/ is about the cards of that family the page draws.
  const doc = loadCatalogueDoc();
  for (const iso of Object.keys((doc.assortment && doc.assortment.countries) || {})) {
    const b = shownBlocks(doc, iso);
    for (const p of [...b.local, ...b.regional, ...b.daily]) {
      const price = purchasablePrice(p);
      if (price === null || price <= 0) continue;
      const fam = FAMILY_TITLES.find((f) => f.match(String(p.name || '').toLowerCase()));
      if (!fam) continue;
      if (!out.has(fam.title)) out.set(fam.title, new Map());
      const byIso = out.get(fam.title);
      if (!byIso.has(iso)) byIso.set(iso, new Set());
      byIso.get(iso).add(activationLabel(p.activation_policy));
    }
  }
  familyLabelsCache = out;
  return out;
}

// `families` is injectable so the regression fixtures run against a fixed map:
// pinned to the live catalogue they would go red the next time the provider
// moved a price, with no stale prose anywhere — and stop every page refresh.
export function checkNamedFamilies(profile, iso, families = familyLabels()) {
  const problems = [];
  for (const text of proseOf(profile)) {
    for (const sentence of sentences(text)) {
      const lower = sentence.toLowerCase();
      const phrases = ACTIVATION_PHRASES.filter(([phrase]) => lower.includes(phrase));
      // One label per sentence, or it is a contrast — «у пакета X с первого
      // использования, а у местных после установки» — and cannot be charged to
      // the family as a whole. Same «both poles» shape as TOPUP_CONTRAST.
      if (phrases.length !== 1) continue;
      for (const q of sentence.matchAll(/«([^»]+)»/g)) {
        const fam = FAMILY_BY_KEY.get(familyKey(q[1]));
        const labels = fam && families.get(fam.title)?.get(iso);
        if (!labels) continue;
        for (const [phrase, label] of phrases) {
          if (!labels.has(label)) {
            problems.push(`активация «${phrase}…» у «${fam.title}» — карточки этого пакета печатают: ${[...labels].sort().join('; ')}`);
          }
        }
      }
    }
  }
  return [...new Set(problems)];
}

/**
 * Every rule that compares the prose with the catalogue — and only those.
 * Structure, quality score and banned phrases do not move when a price does,
 * so they stay in the CLI and out of the refresh job's gate.
 */
// Whether the built RU country page of `slug` prints the template's start-of-term caveat.
const ROOT_DIR = join(PROFILE_DIR, '..', '..');
function templateCaveatPrinted(slug) {
  const f = join(ROOT_DIR, 'ru/esim', String(slug), 'index.html');
  return existsSync(f) && readFileSync(f, 'utf8').includes(`<li>${STEP_CAVEAT}</li>`);
}

export function catalogueProblems(profile, slug, { sheetsBySlug = sheets, families, networkDoc } = {}) {
  const sheet = sheetsBySlug[slug];
  if (!sheet) return ['нет фактшита — страна не в каталоге'];
  return [
    ...checkFacts(profile, sheet),
    ...checkDailyBehaviour(profile, sheet),
    ...checkAttribution(profile, sheet),
    ...checkNamedFamilies(profile, sheet.iso, families),
    // The country page's template prints the start-of-term caveat whenever a card the page shows starts at
    // installation (seo/install-caveat.mjs); it counts only when the BUILT page really carries it
    // (seo/test-install-caveat.mjs holds every built page to the catalogue it was built from).
    ...checkActivationSafety(profile, sheet, { printed: templateCaveatPrinted(slug) ? [INSTALL_CAVEAT_TEXT] : [] }),
    ...checkTopup(profile, sheet),
    ...checkNetworks(profile, sheet, { slug, doc: networkDoc }),
  ];
}

// A page may not promise, without qualification, that the term starts when the
// customer first connects — nor advise installing early as if it were free —
// while some tariff on that same page starts counting AT INSTALLATION.
//
//   Found on four pages on 2026-09-01. Israel was the worst: its three largest
//   LOCAL packages (30, 50 and 100 GB) are `installation`, and the page said
//   «профиль поставить дома по Wi-Fi заранее» flat. China and Singapore made the
//   claim categorically («срок действия начнётся только при первом подключении»,
//   «профиль можно поставить дома за неделю»). The advice burned the very
//   tariffs the pages were selling.
//
//   The escape is not silence: a page passes by acknowledging the exception
//   anywhere in its prose — «после установки» — which is what the card prints
//   for those packages. Taiwan does exactly that and is the model.
// NO \w AND NO \b IN THESE. Both are ASCII-only in JavaScript, and this file
// already carried that warning for `\bот` and applied [\wа-яёА-ЯЁ] in
// RESET_CLAIMS — and then the activation rules were written with `\w` anyway.
// The result: TERM_START matched NOTHING. An adversarial review put ten
// realistic sentences through it, including the exact China sentence quoted in
// this file's own comment as the defect the rule exists for, and got zero hits.
// Four pages told customers to install early and burn the priciest tariff on the
// page while the gate stayed green. Third time this trap has bitten; the
// self-test below exists so there is no fourth.
const CYR = '[\\wа-яёА-ЯЁ]';
const EARLY_INSTALL = new RegExp(
  `(?:поставит${CYR}*|установит${CYR}*|устанавлива${CYR}*|ставит${CYR}*|установк${CYR}*|установленн${CYR}*)[^.!?]{0,70}(?:заранее|дома|до\\s+вылета|до\\s+поездки|до\\s+выезда|за\\s+нескольк${CYR}*\\s+дн${CYR}*|за\\s+недел${CYR}*)`
  + `|(?:заранее|дома|до\\s+вылета)[^.!?]{0,50}(?:поставит${CYR}*|установит${CYR}*|устанавлива${CYR}*|установленн${CYR}*)`, 'i');
const TERM_START = new RegExp(
  `срок[^.!?]{0,90}(?:начн[её]тся|начина${CYR}*|(?<!${CYR})ид[её]т|идти|пойд[её]т|отсчитыва${CYR}*|отсчит${CYR}*)[^.!?]{0,70}(?:перв${CYR}*\\s+(?:подключени|использовани)${CYR}*|подключени${CYR}*\\s+к)`
  + `|с\\s+перв${CYR}*\\s+(?:подключени|использовани)${CYR}*[^.!?]{0,50},\\s*а\\s+не`, 'i');

// `printed`: text the page prints around the authored prose — for a country page, the template's caveat
// (seo/install-caveat.mjs), which it prints exactly when one of its cards starts at installation. A direct call
// without it checks the authored prose alone.
export function checkActivationSafety(profile, sheet, { printed = [] } = {}) {
  const policies = sheet.activation_policies || [];
  if (!policies.includes('installation') && !policies.includes('upon_installation')) return [];
  const all = [...proseOf(profile), ...printed].join(' \n ');
  if (/после установки/i.test(all)) return [];   // страница оговорку делает
  const problems = [];
  for (const text of proseOf(profile)) {
    const t = String(text);
    for (const re of [EARLY_INSTALL, TERM_START]) {
      const m = t.match(re);
      if (m) {
        problems.push(`«${m[0].trim().slice(0, 90)}» — но у части тарифов этой страны срок идёт «после установки eSIM»; оговорки на странице нет`);
      }
    }
  }
  return [...new Set(problems)];
}

// Top-up is a per-package capability (`topup_available`), and two pages made
// OPPOSITE categorical claims about it on 2026-09-01: Vietnam said it is
// impossible (true on 30 of its 44 packages) and Spain said it is available
// (false on 6 of 39, including the two the page's own description advertises).
// Oman and Turkey phrase it correctly — «зависит от тарифа» — and that is the
// shape this rule enforces: say it depends, or do not say it.
// «докупить ПОКРЫТИЕ нельзя» is a different and true statement — top-up adds
// data, never countries — so the object matters. Montenegro tripped the first
// version of this rule saying exactly that, correctly.
const TOPUP_NO = /(?:докупить|пополнить|дополнить)\s+(?:объ[её]м|трафик|гигабайт[а-яё]*|пакет|его|тариф)?[^.!?]{0,70}(?:нельзя|невозможно|не\s+получится|не\s+выйдет)|пополнени[а-яё]*[^.!?]{0,40}(?:нет|недоступн[а-яё]*|не\s+поддерживается)/i;
const TOPUP_NOT_DATA = /покрыти[а-яё]*|стран[ауыое]?\b/i;
const TOPUP_YES = /(?:докупить|пополнить)[^.!?]{0,60}можно|пополнение\s+доступно(?![^.!?]{0,30}(?:не\s+у|у\s+части|зависит))/i;
const TOPUP_HEDGE = /зависит от тарифа|не у всех|не все|у части|отмечен[а-яё]* в карточке|видно (?:по отметке )?в карточке/i;
// A sentence that CONTRASTS two packages — «у дешёвого пополнение отмечено, у
// дорогого нет» — is the per-package truth, not a categorical claim, and it is
// more useful to a reader than the hedge. The rule forbade it anyway, because it
// only knew country-level counts, so four correct sentences were pushed back
// toward vaguer copy on 2026-09-01. A contrast needs BOTH poles in one sentence:
// an affirmative about top-up and a negative. One pole alone is still a claim
// about the whole country and still forbidden.
const TOPUP_CONTRAST = (t) => /пополнени[а-яё]*/i.test(t)
  // «не поддерживается» contains «поддерживает». Without the lookbehind a
  // one-sided negative reads as a contrast and walks straight through.
  && /(?<!не\s)(?:отмечено|отмечена|указано|(?<![а-яё])есть(?![а-яё])|доступно|поддерживает)/i.test(t)
  // \b is ASCII-only in JS: «\bнет\b» never matches inside Cyrillic text. This
  // repo has been bitten by that five times; the boundary is spelled out.
  && /(?:(?<![а-яёa-z])нет(?![а-яёa-z])|не\s+отмечен|не\s+поддерживается|не\s+указан)/i.test(t);

export function checkTopup(profile, sheet) {
  const yes = Number(sheet.topup_yes || 0), no = Number(sheet.topup_no || 0);
  if (!yes && !no) return [];
  const problems = [];
  for (const text of proseOf(profile)) {
    const t = String(text);
    if (TOPUP_HEDGE.test(t) || TOPUP_CONTRAST(t)) continue;
    let m;
    if (yes && (m = t.match(TOPUP_NO)) && !TOPUP_NOT_DATA.test(m[0])) {
      problems.push(`«${m[0].trim().slice(0, 80)}» — но пополнение доступно у ${yes} из ${yes + no} тарифов этой страны`);
    }
    if (no && (m = t.match(TOPUP_YES))) {
      problems.push(`«${m[0].trim().slice(0, 80)}» — но у ${no} из ${yes + no} тарифов этой страны пополнения нет`);
    }
  }
  return [...new Set(problems)];
}

// Coverage quality at a named place. `bulgaria` and `kyrgyzstan` state the site
// policy in as many words — «карт покрытия мы не публикуем» — and on 2026-09-01
// eight pages broke it. All eight were from the 2026-08-12 cohort; none of the
// 31 pages reviewed later carried one. The catalogue describes a PACKAGE
// (network_technologies, speed) and says nothing about a metro line.
// QUALITY OF THE NETWORK IN A PLACE — what no catalogue field can prove. The
// first version caught «уверенный сигнал» and «плотная сеть» and matched none of
// the 1471 corpus fields, while pages said «покрыты уверенно», «закрыты
// уверенно», «связь ровная», «не превращается в офлайн», «5G работает в метро».
// Those came from blog sources on 2026-08-12; not one profile cites an operator
// or regulator. Fixed 2026-10-01 (35 sentences on 14 pages); this keeps them out.
// A page may say what the CARD prints («в строке „Сеть“ стоит 4G») and that we
// publish no coverage maps; it may not promise a city, a train or a coast.
export const PLACE_COVERAGE = /(?:4G|5G|LTE)[^.!?]{0,60}(?:в\s+метро|на\s+станц|в\s+тоннел|в\s+поезд|в\s+галере|покрыт)|уверенн[а-яё]*\s+(?:4G|5G|сигнал)|закрыт[а-яё]*\s+5G|плотн[а-яё]*\s+сет|покрыт[а-яё]*\s+5G|покрыт[аоы]?\s+(?:уверенно|целиком)|уверенно\s+покрыт|закрыт[аоы]?\s+уверенно|связь\s+(?:[а-яё]+\s+)?ровн|ровн[а-яё]*\s+связь|покрыти[ея]\s+ровн|сеть\s+(?:[а-яё]+\s+){0,6}?плотн[а-яё]*(?![а-яё])|не\s+превраща[а-яё]*\s+в\s+офлайн|(?:4G|5G)\s+(?:работает|есть|доступен)\s+в|не\s+станет\s+ограничени|ограничением\s+связь|интернет\s+есть\s+и?\s*в\s+поезд|связь\s+не\s+пропадает|не\s+мешают\s+ни\s+навигаци|со\s+связью[^.!?]{0,40}проблем\s+нет|работает\s+так\s+же,?\s+как\s+на\s+поверхност|покрытие\s+городское|сигнал\s+переходит\s+в\s+(?:4G|5G|LTE)|скорост[а-яё]*[^.!?]{0,30}достаточно\s+для\s+видео|интернет\s+появляется\s+до\s+выход|(?:зоны|город[а-яё]*)\s+покрыт[аоы]?(?![а-яё])|покрыт[аоы]?\s+(?:полностью|целиком|уверенно)|(?:связь|сигнал|сеть)\s+(?:[а-яё]+\s+){0,3}(?:уверенн|ровн)|(?:связь|сигнал|интернет)[^.!?]{0,40}не\s+пропада|без\s+(?:сбоев|перебоев|провалов)|покрыти[ея]\s+(?:[а-яё]+\s+){0,3}полн|(?:в\s+метро|в\s+поезд[а-яё]*|в\s+тоннел[а-яё]*|на\s+станци[а-яё]*)[^.!?]{0,30}(?:4G|5G|LTE|пят[а-яё]+\s+поколени)|пят[а-яё]+\s+поколени[а-яё]*[^.!?]{0,30}в\s+метро|(?:связь|сеть|покрыти[ея]|интернет)[^.!?]{0,40}одн[аоий]+\s+из\s+(?:лучших|самых)|(?:связь|покрыти[ея]|сеть|сигнал|интернет|LTE|4G|5G)[^.!?]{0,40}(?:отличн[а-яё]*|(?<![а-яё])стабильн[а-яё]*|надёжн[а-яё]*|сплошн[а-яё]*|быстр(?:ый|ая|ое)(?![а-яё])|без\s+(?:перебоев|проблем)|хорош(?:ая|ее|ий|о)(?![а-яё])|плотн[а-яё]*|(?<!(?:почти|не)\s)(?:повсюду|везде)|на\s+всех\s+станциях|по\s+всему|в\s+каждом\s+вагоне)|провал[а-яё]*\s+(?:[а-яё]+\s+)?(?:начина|встречаются\s+(?:на|в|там))|(?:сложност[а-яё]*|проблем[а-яё]*)\s+со\s+связью\s+начина|вышек\s+(?:[а-яё]+\s+)?(?:мало|меньше|больше|много)|(?<![а-яё])(?:обычно|в\s+основном)\s+да(?=[^.!?]*(?:связ|сигнал|интернет|навигац|мессенджер))|(?:связь|сигнал|интернет|покрыти[ея])[^.!?]{0,60}(?:обычно|как\s+правило),?\s+(?:есть|работает|устойчив|хорош)|(?<![а-яё])(?:обычно|как\s+правило),?\s+есть\s+(?:связь|сигнал|интернет)|(?<!(?:Кбит|Мбит|Kbps|Mbps|ГБ|МБ)[^.!?]*)для\s+переписки\s+(?:хватает|достаточно)(?![^.!?]*(?:Кбит|Мбит|Kbps|Mbps|ГБ|МБ))|(?<!(?:Кбит|Мбит|Kbps|Mbps)[^.!?]*)скорости\s+хватает\s+для(?![^.!?]*(?:Кбит|Мбит|Kbps|Mbps|лимит))|не\s+про\s+[«\"„]?есть\s+связь|вопрос\s+обычно\s+только\s+в\s|(?:важен|важно)[^.!?]{0,30}а\s+не\s+(?:в\s+)?качеств|важнее,?\s+чем\s+качество\s+сети|(?<![а-яё])(?:та|ту|той)\s+же\s+(?:национальн[а-яё]+\s+)?сет[ьи]|работает[^.!?]{0,40}так\s+же,?\s+как\s+(?:в|на)\s|покрываются\s+одинаково|одинаково\s+покрыт|покрыти[ея]\s+одинаков|(?<![а-яё])работает\s+по\s+всей\s+(?:стран|территори|Греци|Испани|Итали|Франци|Германи|Турци|Япони|Кита|Таиланд|Индонези|Велико|Мальдив|Груз|Арм|Серби|Черногор|Кипр|Вьетнам|Шри)|(?<![а-яё])(?:за)?(?:работает|появляется)\s+(?:сразу\s+)?(?:после\s+посадки|с\s+момента\s+прил[её]та|по\s+прил[её]те)(?![^.!]*\?)|более\s+быстр[а-яё]*\s+сет|быстр[а-яё]*\s+сеть\s+(?:у|в)\s|(?:мессенджеры|звонки|навигация)[^.!?]{0,40}работают\s+(?:из|с|на)\s+(?:бунгало|пляж|номер|отел|вилл|резорт|террас)|связь\s+на\s+(?:трансфер|остров|пляж|катер)[а-яё]*(?![а-яё])(?!\s+(?:[а-яё]+\s+){0,2}(?:зависит|не\s+обещ|может|нужн))(?![^.!]*\?)|в\s+метро\s+интернет\s+(?:идёт|есть|работает)|(?<![а-яё])интернет\s+(?:в|на)\s+[^.!?]{0,40}(?:и\s+)?в\s+горах(?![^.!]*\?)|именно\s+(?:на|в)\s[^.!?]{0,60}(?:связь|сигнал)\s+(?:[а-яё]+\s+)?(?:неровн|слаб|пропада)|(?<![а-яё])(?:только|лишь)\s+(?:в|на)\s[^.!?]{0,40}(?:связь|сигнал)[^.!?]{0,20}(?:пропада|неровн|слаб)|(?:связь|сигнал)[^.!?]{0,30}(?:пропада|неровн|слаб)[^.!?]{0,20}(?<![а-яё])(?:только|лишь)\s+(?:в|на)\s/i;

// «Карт покрытия мы не публикуем» is the honest hedge — but «покрытия» inside it
// would satisfy «5G … покрыт». The SPAN is removed before matching, never the
// sentence skipped: a hedge beside a real promise must not launder it.
const HEDGE_SPAN = /карт[аы]?\s+покрытия\s+мы\s+не\s+публикуем/gi;

// «Горы — исключение» as a card heading: the exception to what? To «everywhere
// else is fine» — the promise the heading makes without saying it.
const PLACE_WORD = String.raw`(?:гор[аыу]?|горн[а-яё]+|остров(?:а|ов|е|ам|ах)?|пустын[яиюе]|трасс[аыеи]?|метро|север(?:е|а)?|юг(?:е|а)?|побережь[еяю]|ущель[еяи]|серпантин(?:ы|а|ах)?|деревн[яи]|глубинк[аи]|провинци[яи]|парк(?:и|а|ов|ах)?|джунгли|перегон(?:ы|а|ах)?|тоннел[ьиях]+)`;
export const EXCEPTION_HEADING = new RegExp(
  String.raw`^(?=[^—–-]*(?<![а-яё])${PLACE_WORD}(?![а-яё]))[^—–-]+[—–-]\s*(?!не\s)(?:[а-яё]+\s+)?исключени[еяй]\s*[.!]?$|^исключени[еяй]\s*[—–-]\s*${PLACE_WORD}(?![а-яё])`,
  'i');

// Network facts a PRIMARY source supports: regulator, transport authority or
// operator domains only — a blog does not qualify, however good. Each fact has
// a review_by date; past it, the fact stops counting and the gate goes red, so
// «4G and 5G on sections of the Tube» cannot quietly outlive the rollout.
// Bound to the page: a TfL URL attests London, not Berlin.
export const PRIMARY_NETWORK_SOURCES = Object.freeze({
  uae: Object.freeze(['tdra.gov.ae']),
  'united-kingdom': Object.freeze(['tfl.gov.uk']),
});
export function validNetworkFact(f, slug, today = new Date().toISOString().slice(0, 10), sources = null) {
  if (!f || typeof f.text !== 'string' || typeof f.field !== 'string') return false;
  let url;
  try { url = new URL(String(f.source)); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname;
  const domains = (slug && Object.hasOwn(PRIMARY_NETWORK_SOURCES, slug)) ? PRIMARY_NETWORK_SOURCES[slug] : [];
  if (!domains.some((d) => host === d || host.endsWith(`.${d}`))) return false;
  if (sources && !sources.includes(f.source)) return false;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(String(f.checked)) || !day.test(String(f.review_by))) return false;
  // At most six months between a check and its review: a fact about a rollout
  // in progress must be looked at again, not parked until 2099.
  const limit = new Date(`${f.checked}T00:00:00Z`); limit.setUTCMonth(limit.getUTCMonth() + 6);
  if (String(f.review_by) > limit.toISOString().slice(0, 10)) return false;
  return String(f.review_by) >= today;
}

function proseFieldsOf(profile) {
  const out = [];
  for (const k of ['title', 'description', 'h1', 'lead']) if (typeof profile[k] === 'string') out.push([k, profile[k]]);
  (profile.intro || []).forEach((t, i) => typeof t === 'string' && out.push([`intro[${i}]`, t]));
  (profile.why || []).forEach((w, i) => { if (w && w.h) out.push([`why[${i}].h`, w.h]); if (w && w.p) out.push([`why[${i}].p`, w.p]); });
  (profile.faq || []).forEach((f, i) => { if (f && f.q) out.push([`faq[${i}].q`, f.q]); if (f && f.a) out.push([`faq[${i}].a`, f.a]); });
  const n = profile.dual_sim_note;
  if (typeof n === 'string') out.push(['dual_sim_note', n]);
  else if (n && typeof n === 'object') for (const k of ['text', 'anchor']) if (typeof n[k] === 'string') out.push([`dual_sim_note.${k}`, n[k]]);
  // The SEO-pilot words (title name, angle heading, description tail, price heading
  // and question) reach the page like any other prose, so every gate reads them.
  if (profile.seo_pilot && typeof profile.seo_pilot === 'object') {
    for (const [k, v] of Object.entries(profile.seo_pilot)) if (typeof v === 'string') out.push([`seo_pilot.${k}`, v]);
  }
  return out;
}

export function checkCoverageClaims(profile, { slug = null, today } = {}) {
  const norm = (t) => String(t).replace(/\s+/g, ' ').trim();
  const declared = new Set((profile.network_facts || []).filter((f) => validNetworkFact(f, slug, today, profile.sources || [])).map((f) => `${f.field}|${norm(f.text)}`));
  const problems = [];
  for (const [field, text] of proseFieldsOf(profile)) {
    for (const sentence of norm(text).split(/(?<=[.!?…])\s+/)) {
      if (declared.has(`${field}|${sentence}`)) continue;
      const m = sentence.replace(HEDGE_SPAN, ' ').match(PLACE_COVERAGE);
      if (!m && /\.h$/.test(field) && EXCEPTION_HEADING.test(sentence)) {
        problems.push(`качество связи в конкретном месте: заголовок «${sentence}» — «исключение» подразумевает, что везде остальное в порядке`);
        continue;
      }
      if (m) problems.push(`качество связи в конкретном месте: «${m[0].trim().slice(0, 70)}» — каталог описывает пакет, а не место`);
    }
  }
  return [...new Set(problems)];
}

// Operator names. Two rules:
//   * «три сети» — a count of networks no card prints (kept from 2026-09);
//   * every operator NAME is anchored to the block its sentence is about and
//     checked against THAT block of the page (seo/network-claims.mjs). Until
//     2026-10-29 the only operator fact was one set merged over every package of
//     the country, and no rule even read it: «местные тарифы Чили — на WOM» would
//     have passed after the local plans moved to movistar / CLARO CL.
// `doc` is injectable for fixtures; by default the snapshot every gate reads.
export function checkNetworks(profile, sheet, { slug = null, doc } = {}) {
  const problems = [];
  for (const text of proseOf(profile)) {
    // NOT \b — ASCII-only, and there is no word boundary before a Cyrillic «т».
    // Fifth time in this session. The rule is in CLAUDE.md; it keeps being
    // written from muscle memory anyway.
    for (const m of String(text).matchAll(/(?:^|[\s(«,—-])(?:три|трёх|четыре)\s+сет[иейь]/gi)) {
      problems.push(`«${m[0]}» — карточка не печатает список операторов, а «N сетей» — только у пакетов-двойников`);
    }
  }
  const d = doc || loadNetworkDoc();
  problems.push(...checkNetworkClaims(profile, slug, { doc: d }));
  // The sheet's per-block operators are the writer's reference; they must be the
  // ones this check reads, or a writer reads one catalogue and the gate another.
  if (sheet && sheet.iso && sheet.networks_by_block !== undefined) {
    const now = networksByBlock(d, sheet.iso);
    if (JSON.stringify(now) !== JSON.stringify(sheet.networks_by_block)) {
      problems.push('seo/fact-sheets.json: networks_by_block не совпадает с assets/catalog.json — пересоберите: node seo/fact-sheet.mjs');
    }
  }
  return [...new Set(problems)];
}

function checkStructure(profile) {
  const p = [];
  const title = profile.title || '';
  const desc = profile.description || '';
  if (title && (title.length < 30 || title.length > 65)) p.push(`title ${title.length} симв. (нужно 30–65)`);
  if (desc && (desc.length < 110 || desc.length > 165)) p.push(`description ${desc.length} симв. (нужно 110–165)`);
  if (profile.h1 && title && profile.h1.trim() === title.trim()) p.push('h1 дословно повторяет title');
  const faq = Array.isArray(profile.faq) ? profile.faq : [];
  if (faq.length && faq.length < 4) p.push(`FAQ ${faq.length} — мало для разметки, нужно ≥4`);
  for (const f of faq) {
    if (!f || !f.q || !f.a) p.push('в FAQ есть пункт без вопроса или без ответа');
    else if (String(f.a).length < 80) p.push(`ответ слишком короткий: «${String(f.q).slice(0, 40)}»`);
  }
  const intro = Array.isArray(profile.intro) ? profile.intro : [];
  if (intro.some((x) => typeof x !== 'string' || x.length < 120)) p.push('в intro есть абзац короче 120 символов');
  const why = Array.isArray(profile.why) ? profile.why : [];
  if (why.length && why.length < 3) p.push(`why ${why.length} — нужно ≥3`);
  return p;
}

function checkBanned(profile) {
  const text = proseOf(profile).join(' ').toLowerCase();
  return BANNED_PHRASES.filter((b) => text.includes(b)).map((b) => `штамп: «${b}»`);
}

// ---------------------------------------------------------------------------
// The CLI. Only when node was pointed at this file: test-profile-catalogue.mjs
// imports the rules above, and importing must not review 46 pages and exit.

// realpath: node resolves the main module through symlinks (macOS /tmp is one),
// and comparing against the raw argv made the CLI a silent no-op there.
const invokedAs = process.argv[1] && existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : '';
if (invokedAs && import.meta.url === pathToFileURL(invokedAs).href) {
const argv = process.argv.slice(2);
const all = existsSync(PROFILE_DIR)
  ? readdirSync(PROFILE_DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''))
  : [];
const scope = argv.length ? argv : all;

const corpus = all.map((slug) => {
  try { return corpusEntry(slug, JSON.parse(readFileSync(join(PROFILE_DIR, `${slug}.json`), 'utf8'))); }
  catch { return corpusEntry(slug, null); }
});

let failed = 0;
for (const slug of scope) {
  const file = join(PROFILE_DIR, `${slug}.json`);
  if (!existsSync(file)) { console.log(`\n✗ ${slug}: профиля нет`); failed++; continue; }
  let profile;
  try { profile = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { console.log(`\n✗ ${slug}: JSON не разбирается — ${e.message}`); failed++; continue; }

  const problems = [
    ...catalogueProblems(profile, slug),
    ...checkCoverageClaims(profile, { slug }),
    ...checkStructure(profile),
    ...checkBanned(profile),
  ];
  const unknown = Object.keys(profile).filter((k) => !EDITORIAL_KEYS.includes(k)
    && !['status', 'priority', 'quality_score', 'traffic_bucket', 'search_intent', 'paa',
      'related_topics', 'faq_candidates', 'sources', 'reviewed_by', 'reviewed_at',
      'last_reviewed', 'next_review', 'editor_notes', 'notes', 'research_method',
      'locked', 'locked_by', 'locked_reason', 'ab_test',
      'coverage_claims', 'coverage_claims_waived', 'network_facts', 'network_claims', 'network_claims_waived',
      'price_claims', 'price_claims_waived'].includes(k));
  if (unknown.length) problems.push(`неизвестные поля: ${unknown.join(', ')}`);

  const q = scoreProfile(profile, { slug, corpus });
  if (q.score < 80) problems.push(`Quality Score ${q.score} (<80): ${q.penalties.join('; ') || q.band}`);

  if (problems.length) {
    failed++;
    console.log(`\n✗ ${slug}  score ${q.score}`);
    for (const x of problems) console.log(`    ${x}`);
  } else {
    console.log(`✓ ${slug}  score ${q.score}  ${q.band}`);
  }
}

console.log(`\nПроверено ${scope.length}, замечаний в ${failed}.`);
process.exit(failed ? 1 : 0);
}
