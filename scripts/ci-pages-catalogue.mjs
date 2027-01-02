#!/usr/bin/env node
// CI ONLY — test the committed pages against the catalogue they were built from.
//
// WHY (2026-11-03). «Refresh static catalog cache» commits assets/catalog.json
// and seo/global-plan-facts.json straight to main after every provider sync;
// the pages built from them reach main only through the SEO refresh PR, which a
// person merges. Since the auto-import went live (2026-11-02) the catalogue moves
// every slot, so main is almost never a pair: on 60dfd0e the pages were built
// from the snapshot of 2026-10-31 05:55, the catalogue was four refreshes newer,
// and `npm test` failed 64 tests on every PR — each one «the page does not match
// the catalogue», none about the PR. With the pages' own catalogue put back the
// same tree passed 1846 of 1846.
//
// WHAT. The pages record their catalogue: seo/catalogue-countries.json and
// seo/fact-sheets.json carry `fetched_at` = that snapshot's `generated_at`.
// If assets/catalog.json is that snapshot AND seo/global-plan-facts.json holds the
// pages' facts, nothing happens. Otherwise this finds the commit that wrote the
// snapshot and the pages' facts on it (factsSource: the newest commit on that
// catalogue at or before the pages landed — the bot may commit the facts alone,
// e.g. when a hold lifts) and restores BOTH files from that one commit — in the CI
// checkout only, never committed —
// and says so in the job summary: how many catalogue refreshes the pages are
// behind, and that TODAY's catalogue is checked by the SEO refresh
// (.github/workflows/seo-refresh-pr.yml), which rebuilds the pages from it and
// runs the same gates before anything can reach main.
//
// IT REFUSES (exit 1) rather than guess: pages without one provenance, a
// snapshot not in the history, two commits whose catalogues share a generated_at
// but differ, or ANY commit after it that touched either file and is not the
// catalogue bot's own refresh commit touching only those two.
//
//   node scripts/ci-pages-catalogue.mjs            (CI: restore, report)
//   node scripts/ci-pages-catalogue.mjs --dry-run  (report only)

import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const FILES = Object.freeze(['assets/catalog.json', 'seo/global-plan-facts.json']);
export const PROVENANCE_FILES = Object.freeze(['seo/catalogue-countries.json', 'seo/fact-sheets.json']);
const BOT = 'github-actions[bot]|41898282+github-actions[bot]@users.noreply.github.com';
const BOT_SUBJECT = /^chore: refresh static catalog cache \(\d+ packages\)$/;

const git = (root, args, opts = {}) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
const generatedAt = (text) => (/"generated_at":\s*"([^"]+)"/.exec(String(text).slice(0, 4096)) || [])[1] || null;

/** The pages' catalogue, by the one `fetched_at` their generated files share. */
export function pagesProvenance(root) {
  const seen = PROVENANCE_FILES.map((f) => ({ f, at: JSON.parse(readFileSync(join(root, f), 'utf8')).fetched_at || null }));
  const at = [...new Set(seen.map((x) => x.at))];
  if (at.length !== 1 || !at[0]) throw new Error(`the generated files disagree on their catalogue: ${seen.map((x) => `${x.f} → ${x.at}`).join(', ')}`);
  return at[0];
}

const isAncestor = (root, a, b) => {
  try { execFileSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: root, stdio: 'ignore' }); return true; } catch { return false; }
};

/**
 * The commit whose seo/global-plan-facts.json the pages were built with.
 *
 * WHY (2027-01-02). The catalogue bot can commit the FACTS alone, on the same
 * catalogue: when a held sentence's hold lifts (or a new hold starts) after an
 * authored change, it rewrites seo/global-plan-facts.json and leaves
 * assets/catalog.json as it was. On 2027-01-01 the catalogue of 12:01 was written
 * by 6af00bb77 with AE and MV held; 9259874b2 (15:01) lifted both holds on the
 * same catalogue; the SEO refresh (#278) built the pages with 9259874b2's facts.
 * Once the bot committed a newer catalogue (17:31) this script restored the facts
 * of 6af00bb77 — the commit that WROTE the catalogue — and 21 tests of the UAE and
 * Maldives pages in four languages failed on every PR: the committed pages were
 * tested against facts they were never built from.
 *
 * WHAT. The pages are built from the history as it stood when they landed: the
 * last commit that touched their provenance files. Their facts are those of the
 * newest commit at or before it that touched the catalogue or the facts AND still
 * carries the pages' catalogue. Its catalogue must be byte-identical to the one
 * the writer committed — facts are never paired with another catalogue state.
 */
export function factsSource(root, at, writer) {
  const pagesCommit = git(root, ['log', '-1', '--format=%H', '--', ...PROVENANCE_FILES]).trim();
  const upTo = pagesCommit && isAncestor(root, writer, pagesCommit) ? pagesCommit : writer;
  const log = git(root, ['log', '--format=%H', upTo, '--', ...FILES]).split('\n').filter(Boolean);
  const source = log.find((sha) => generatedAt(git(root, ['show', `${sha}:${FILES[0]}`])) === at) || writer;
  const blob = (sha) => git(root, ['rev-parse', `${sha}:${FILES[0]}`]).trim();
  if (blob(source) !== blob(writer)) {
    throw new Error(`${source.slice(0, 9)} carries a catalogue with generated_at ${at} that differs from the one ${writer.slice(0, 9)} wrote — refusing to pair its facts with either`);
  }
  return source;
}

/** Bot-only refresh commits after `from` that touched the catalogue or the facts; anything else is refused. */
function botCommitsAfter(root, from) {
  const behind = [];
  for (const line of git(root, ['log', '--format=%H%x09%an|%ae%x09%s', `${from}..HEAD`, '--', ...FILES]).split('\n').filter(Boolean)) {
    const [sha, who, subject] = line.split('\t');
    const touched = git(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', sha]).split('\n').filter(Boolean);
    const foreign = touched.filter((f) => !FILES.includes(f));
    if (who !== BOT || !BOT_SUBJECT.test(subject) || foreign.length) {
      throw new Error(`${sha.slice(0, 9)} «${subject}» (${who}) changed the catalogue and is not the catalogue bot's refresh${foreign.length ? ` — it also touched ${foreign.join(', ')}` : ''}; rebuild the pages (node seo/build-all.mjs) in that change instead`);
    }
    behind.push({ sha, subject });
  }
  return behind;
}

/**
 * Where the working tree's catalogue and facts stand against the pages'.
 * @returns {{ consistent: true, at }
 *   | { consistent: false, at, current, commit, source, behind, factsOnly }}
 *   `commit` wrote the pages' catalogue; `source` is the commit both files are
 *   restored from (the pages' facts on that same catalogue); `factsOnly` = the
 *   catalogue already is the pages' one and only the facts differ.
 */
export function locate(root) {
  const at = pagesProvenance(root);
  const current = generatedAt(readFileSync(join(root, FILES[0]), 'utf8'));
  const log = git(root, ['log', '--format=%H', '--', FILES[0]]).split('\n').filter(Boolean);
  const writers = log.filter((sha) => generatedAt(git(root, ['show', `${sha}:${FILES[0]}`])) === at);
  const commit = writers[0];
  const blobs = new Set(writers.map((sha) => git(root, ['rev-parse', `${sha}:${FILES[0]}`]).trim()));
  if (blobs.size > 1) {
    throw new Error(`${writers.length} commits wrote a catalogue with generated_at ${at} and they differ (${writers.map((x) => x.slice(0, 9)).join(', ')}) — refusing to pair its facts with either`);
  }
  if (!commit) {
    if (current === at) return { consistent: true, at };
    throw new Error(`no commit in this history wrote the pages' catalogue (generated_at ${at}) — is the checkout shallow (fetch-depth: 0)?`);
  }
  const source = factsSource(root, at, commit);
  const behind = botCommitsAfter(root, source);
  if (current === at) {
    const factsHere = readFileSync(join(root, FILES[1]), 'utf8');
    if (factsHere === git(root, ['show', `${source}:${FILES[1]}`])) return { consistent: true, at };
    return { consistent: false, at, current, commit, source, behind, factsOnly: true };
  }
  botCommitsAfter(root, commit);
  return { consistent: false, at, current, commit, source, behind, factsOnly: false };
}

/** Both files from ONE commit — the catalogue and the facts of the same state. */
export function restore(root, source) {
  for (const f of FILES) writeFileSync(join(root, f), git(root, ['show', `${source}:${f}`]));
}

const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);

export function report(r, { restored = true } = {}) {
  if (r.consistent) return `Страницы и каталог согласованы: assets/catalog.json — тот снимок (${r.at}), из которого собраны страницы.`;
  const n = r.behind.length;
  const fromWhere = r.source === r.commit ? `коммит ${r.commit.slice(0, 9)}` : `коммит ${r.commit.slice(0, 9)}; факты страниц на этом же каталоге — ${r.source.slice(0, 9)}`;
  return [
    r.factsOnly
      ? `Каталог — тот снимок (${r.at}), из которого собраны страницы, но seo/global-plan-facts.json новее фактов страниц (${fromWhere}); бот после них ${n} ${plural(n, 'раз', 'раза', 'раз')} менял факты без смены каталога.`
      : `Страницы собраны из каталога ${r.at} (${fromWhere}); assets/catalog.json новее на ${n} ${plural(n, 'обновление', 'обновления', 'обновлений')} бота (${r.current}).`,
    restored
      ? `Тесты этого прогона проверяют закоммиченные страницы на ИХ каталоге и ИХ фактах: assets/catalog.json и seo/global-plan-facts.json восстановлены из ${r.source.slice(0, 9)} только в рабочей копии CI.`
      : '(--dry-run: файлы не тронуты.)',
    'Соответствие текстов СЕГОДНЯШНЕМУ каталогу проверяет «SEO refresh PR» (.github/workflows/seo-refresh-pr.yml): он пересобирает страницы из него и прогоняет те же проверки до того, как что-либо попадёт в main.',
    ...r.behind.map((b) => `  - ${b.sha.slice(0, 9)} ${b.subject}`),
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const r = locate(root);
    const dry = process.argv.includes('--dry-run');
    if (!r.consistent && !dry) restore(root, r.source);
    const text = report(r, { restored: !dry });
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Каталог страниц\n\n${text}\n`);
    if (!r.consistent && process.env.GITHUB_ACTIONS) console.log(`::notice title=Каталог страниц::страницы отстают от assets/catalog.json на ${r.behind.length} обновлений бота; тесты идут на каталоге и фактах страниц ${r.source.slice(0, 9)}`);
  } catch (error) {
    console.error(`ОСТАНОВ: ${error.message}`);
    process.exit(1);
  }
}
