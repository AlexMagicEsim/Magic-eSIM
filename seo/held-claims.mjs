/**
 * HELD AUTHORED SENTENCES — the one reader of `seo/global-plan-facts.json` → `held`.
 *
 * «Refresh static catalog cache» checks every English / Spanish `plan_claims` sentence against the new USD facts
 * (scripts/update-global-plan-facts.mjs, seo/content-facts-guard.mjs). A country whose sentence the new facts
 * contradict is HELD: its page keeps the previous facts, every other country publishes. The hold protects the
 * static «Plans at a glance» block — it does NOT make the sentence true: the plan cards load the live catalogue, so
 * the published page prints a sentence its own cards contradict until a person rewrites it.
 *
 * WHY THIS MODULE (2027-01-01). MV was held from 2026-12-24 and AE from 2026-12-31 and nobody acted: the catalogue
 * job reported it as a `::warning::` on a green run, and the SEO refresh PR body carried it as ONE line with two ISO
 * codes among fifty others — no sentence, no page, no age. Both sentences stayed live (storefront #275 rewrote them).
 * So the hold is now reported with its sentences, everywhere a person looks:
 *   - the refresh PR body: a section ABOVE the risk block (`renderHeldSection`), risk HIGH (`seo/refresh-summary.mjs`);
 *   - the refresh PR title (`titleSuffix`);
 *   - the refresh run summary and a `::warning::` per sentence even when nothing changed and no PR is opened
 *     (`node seo/held-claims.mjs --report`);
 *   - the shadow verdict is never «auto» while anything is held (`scripts/seo-auto-publish-shadow.mjs`).
 * Reporting only: no check is loosened, nothing here can fail a build.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_SITE_LOCALES, LOCALES } from './locales.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FACTS = join(ROOT, 'seo/global-plan-facts.json');
const ISO = /^[A-Z]{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FILE = /^seo\/content-([a-z]{2}(?:-[A-Za-z]+)?)\/([a-z0-9-]+)\.json$/;
export const MAX_CLAIMS_PER_COUNTRY = 20;

/** The claims a conflict list records for one country: [{ file, quote, problem }], bounded, in order. */
export function claimsFor(conflicts, iso) {
  const out = [];
  for (const c of conflicts || []) {
    if (!c || c.iso !== iso) continue;
    for (const p of c.problems || []) {
      if (out.length >= MAX_CLAIMS_PER_COUNTRY) return out;
      out.push({ file: String(c.file), quote: typeof p.quote === 'string' ? p.quote : null, problem: String(p.problem) });
    }
  }
  return out;
}

/** Problems with one `held` entry's shape (used by validateFacts). `claims` is optional: entries written before
 *  2027-01-01 carry `since` only. */
export function heldEntryProblems(iso, h) {
  const out = [];
  if (!h || typeof h !== 'object' || Array.isArray(h)) return [`held.${iso}: not an object`];
  const keys = Object.keys(h);
  if (keys.some((k) => k !== 'since' && k !== 'claims')) out.push(`held.${iso}: only since and claims`);
  if (typeof h.since !== 'string' || !DATE.test(h.since)) out.push(`held.${iso}: { since: YYYY-MM-DD }`);
  if ('claims' in h) {
    if (!Array.isArray(h.claims) || h.claims.length > MAX_CLAIMS_PER_COUNTRY) out.push(`held.${iso}.claims: an array of at most ${MAX_CLAIMS_PER_COUNTRY}`);
    else h.claims.forEach((c, i) => {
      if (!c || typeof c !== 'object' || Object.keys(c).sort().join() !== 'file,problem,quote'
        || typeof c.file !== 'string' || !FILE.test(c.file) || typeof c.problem !== 'string' || !c.problem
        || !(c.quote === null || (typeof c.quote === 'string' && c.quote))) out.push(`held.${iso}.claims[${i}]: { file: seo/content-<lang>/<slug>.json, quote, problem }`);
    });
  }
  return out;
}

/** Where a content file's page is, and whether that language is published. */
export function pageOf(file) {
  const m = FILE.exec(String(file));
  if (!m) return { path: null, public: false };
  const prefix = m[1];
  const loc = LOCALES.find((l) => l.prefix === prefix);
  const path = prefix === 'en' ? `/destinations/${m[2]}/` : `/${prefix}/esim/${m[2]}/`;
  return { path, public: !!loc && PUBLIC_SITE_LOCALES.includes(loc.code) };
}

/** Normalised held list from a facts document: [{ iso, since, days, claims }], sorted by ISO. Tolerant: a malformed
 *  entry is still listed (as far as it can be read) — a report never hides a hold. */
export function heldList(facts, today = new Date().toISOString().slice(0, 10)) {
  const held = facts && facts.held && typeof facts.held === 'object' && !Array.isArray(facts.held) ? facts.held : {};
  return Object.keys(held).filter((iso) => ISO.test(iso)).sort().map((iso) => {
    const h = held[iso] || {};
    const since = typeof h.since === 'string' && DATE.test(h.since) ? h.since : null;
    const days = since ? Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 864e5)) : null;
    const claims = Array.isArray(h.claims) ? h.claims.filter((c) => c && typeof c === 'object') : null;
    return { iso, since, days, claims };
  });
}

export function readHeld(file = FACTS, today) {
  try { return heldList(JSON.parse(readFileSync(file, 'utf8')), today); } catch { return []; }
}

/** « — ⚠ удержано: AE, MV» for the PR title, '' when nothing is held. */
export function titleSuffix(list) {
  return list.length ? ` — ⚠ удержано: ${list.slice(0, 10).map((h) => h.iso).join(', ')}${list.length > 10 ? ' …' : ''}` : '';
}

const md = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/([\\`*_[\]<>|])/g, '\\$1');

/** The markdown section. Empty string when nothing is held. */
export function renderHeldSection(list) {
  if (!list.length) return '';
  const L = [];
  L.push(`## ⛔ Удержано проверкой каталога: ${list.length} ${list.length === 1 ? 'страна' : 'стран(ы)'} — предложение на странице противоречит каталогу`, '');
  L.push('Новые факты USD опровергли авторское предложение. Страна удержана на прежних фактах (`seo/global-plan-facts.json` → `held`),',
    'но **само предложение остаётся на странице**, а карточки тарифов грузят живой каталог — читатель видит противоречие.',
    'Перепишите каждое предложение в указанном файле так, чтобы оно было верно при любом составе тарифов;',
    'проверку не ослабляйте. После слияния задание каталога снимет удержание само.', '');
  for (const h of list) {
    const age = h.days === null ? 'дата неизвестна' : `${h.days} дн.`;
    L.push(`### ${h.iso} — удержано с ${h.since || '?'} (${age})`, '');
    if (!h.claims || !h.claims.length) {
      L.push('- предложения не записаны (удержание старше этого отчёта) — покажет `node seo/content-en.mjs --check <slug>` и `--lang es`', '');
      continue;
    }
    for (const c of h.claims.slice(0, MAX_CLAIMS_PER_COUNTRY)) {
      const page = pageOf(c.file);
      const where = page.path ? `${page.path}${page.public ? ' (опубликована)' : ' (скрыта)'}` : '?';
      L.push(`- \`${md(c.file)}\` → ${where}`);
      if (c.quote) L.push(`  - «${md(c.quote)}»`);
      L.push(`  - ${md(c.problem)}`);
    }
    L.push('');
  }
  return L.join('\n');
}

/** One `::warning::` line per held sentence (GitHub annotations), and one per country without recorded sentences. */
export function annotations(list) {
  const out = [];
  for (const h of list) {
    if (!h.claims || !h.claims.length) { out.push(`::warning::SEO: ${h.iso} удержан с ${h.since || '?'} — предложение противоречит каталогу (seo/global-plan-facts.json → held)`); continue; }
    for (const c of h.claims) out.push(`::warning file=${c.file}::SEO: ${h.iso} удержан с ${h.since || '?'} — «${String(c.quote || c.problem).replace(/[\r\n]+/g, ' ')}»`);
  }
  return out;
}

// `node seo/held-claims.mjs --report` — the markdown section (for $GITHUB_STEP_SUMMARY); `--annotations` — the
// `::warning::` lines (GitHub reads workflow commands from stdout); `--title-suffix` — the PR title suffix.
// Always exit 0.
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const list = readHeld();
  if (process.argv.includes('--title-suffix')) process.stdout.write(titleSuffix(list));
  else if (process.argv.includes('--annotations')) for (const a of annotations(list)) console.log(a);
  else if (process.argv.includes('--report')) {
    const s = renderHeldSection(list);
    if (s) process.stdout.write(`${s}\n`);
  }
}
