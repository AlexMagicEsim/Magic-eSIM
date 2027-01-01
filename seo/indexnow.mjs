/*
 * IndexNow for magicesim.store — tells Yandex (and, through IndexNow, the other participating engines) which PUBLISHED
 * pages CHANGED in a deployment. Until 2027-01-01 only the RU segment could be sent; since the EN-only publication
 * (2026-11-09) that segment is hidden, so nothing was sent at all while the English pages moved. Now any page of the
 * published site may go — the public English SEO pages today — and never a hidden language, a 404 or a technical URL.
 *
 * Why: the Yandex Webmaster recrawl API answers 504 since the October 2026 data-centre outage
 * (MAGIC_ESIM_YANDEX_CRAWL_DIAGNOSIS_2026-11-06.md); IndexNow is Yandex's own second channel
 * (https://yandex.ru/support/webmaster/ru/indexing-options/index-now, protocol https://www.indexnow.org/documentation).
 *
 * The rules this module enforces, each pinned by seo/test-indexnow.mjs:
 *   * WHAT changed is read from seo/sitemap-lastmod.json — the file whose `lastmod` moves only when a page's
 *     SUBSTANTIVE content moves (asset stamps, header/footer, CSP, i18n bundle are stripped from its hash). A URL is a
 *     candidate when its lastmod or hash differs between the previous deployment and this one, or it is new. Never the
 *     whole sitemap: a missing previous state sends NOTHING.
 *     PLUS (2026-11-06) a page whose set of links inside the site (<a href>) differs between the two deployed commits:
 *     the footer is chrome and moves no lastmod, but a new site-wide link is a real change of every page that carries
 *     it. Asset stamps, CSS, scripts never count; lastmod is not touched by this rule.
 *   * WHICH URLs may be sent: only https://magicesim.store/… URLs that are <loc>s of the PUBLISHED sitemap at this commit
 *     (scripts/indexnow-submit.mjs passes it through seo/publication-scope.mjs scopeSitemap), that are PUBLIC pages
 *     (isPublicSiteUrl: not of a hidden language — checked again here, independently of the sitemap —, not a technical
 *     path, a page path ending in «/» or one of the Russian root documents), without query or fragment, allowed by
 *     robots.txt for Yandex, with a self canonical and no noindex at this commit, and — on the live site — answering 200
 *     without a redirect, with a self canonical and no noindex. Nothing a caller passes in can add a URL: the list is
 *     derived, never supplied.
 *   * HOW MUCH: the URLs go in batches of at most BATCH_SIZE, one POST per batch, one after another with BATCH_PAUSE_MS
 *     between them (Yandex takes up to 10 000 URLs per POST but answers 429 to a stream of requests from one IP). At
 *     most MAX_URLS per run (the RU sitemap holds 210 URLs on 2026-11-06): more means something is wrong (a lost base,
 *     a rename) and nothing is sent.
 *   * RETRIES: per batch, 429 / 5xx / network errors are retried at most RETRY_DELAYS_MS.length times (Retry-After
 *     honoured up to RETRY_AFTER_CAP_MS); 400/403/422 are our errors: no retry. A batch that fails is recorded and the
 *     next batch is still sent. All waiting of a run (retries and pauses) fits in WAIT_BUDGET_MS: a wait that would pass
 *     it is not taken — the batch is recorded as given up and the batches not started as not sent. Nothing is ever
 *     re-sent by a later run: the next deployment sends only its own changes.
 *   * THE KEY is a public value by design (the key file is served at /<key>.txt), but it is never written to a log.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES, RU_CODE } from './locales.mjs';
import { scopeOf, isHiddenLanguageUrl } from './publication-scope.mjs';

export const ORIGIN = 'https://magicesim.store';
export const HOST = 'magicesim.store';
/** Yandex's own endpoint (IndexNow shares submissions between participating engines). Fixed — not configurable. */
export const ENDPOINT = 'https://yandex.com/indexnow';
/** One POST per batch. Yandex's own ceiling is 10 000 URLs per POST; 100 keeps a failed batch small. */
export const BATCH_SIZE = 100;
export const BATCH_PAUSE_MS = 10_000;
/** A sanity ceiling, not a quota: the RU sitemap holds 210 URLs (2026-11-06); more means a lost base. */
export const MAX_URLS = 1000;
/** All sleeping of one run — retries plus pauses between batches. The workflow's timeout leaves room for it. */
export const WAIT_BUDGET_MS = 15 * 60_000;
export const RETRY_DELAYS_MS = Object.freeze([30_000, 120_000]);
export const RETRY_AFTER_CAP_MS = 300_000;
/** Yandex: «для одного URL рекомендуется пауза 10 минут между отправками». */
export const SAME_URL_PAUSE_MS = 10 * 60_000;

/** The key file: <key>.txt in the site root, 32 lowercase hex characters, the file holding exactly its own name. */
export const KEY_FILE_RE = /^([0-9a-f]{32})\.txt$/;

/** Every language prefix the registry knows (published or not) other than Russian's. */
export const FOREIGN_PREFIXES = Object.freeze([...new Set(LOCALES.filter((l) => l.code !== RU_CODE).map((l) => l.prefix).filter(Boolean))]);

/** The Russian documents that kept their root addresses (seo/url-migration.mjs STAYS): the only pages that are files,
 *  not «…/» paths. Public only while Russian is (seo/publication-scope.mjs hides them with it). */
export const RU_ROOT_DOCUMENTS = Object.freeze(['/terms.html', '/privacy.html']);
/** Paths that are never a page to index, whatever a sitemap says: the Mini App, private payment links, assets, the
 *  well-known folder. (robots.txt blocks /app/ and the payment pages too; this does not depend on it.) */
export const NOT_PAGES = Object.freeze(['/app/', '/pay/', '/assets/', '/.well-known/']);

/** Finds the single valid key file in `root`. Throws on none, on two, or on a file whose content is not its name. */
export function readKey(root) {
  const found = readdirSync(root).filter((f) => KEY_FILE_RE.test(f));
  if (found.length !== 1) throw new Error(`IndexNow: expected exactly one key file <32 hex>.txt in the root, found ${found.length}`);
  const [file] = found;
  const key = KEY_FILE_RE.exec(file)[1];
  const body = readFileSync(join(root, file), 'utf8');
  if (body !== key) throw new Error('IndexNow: the key file must contain exactly its own name (no newline, no BOM, no markup)');
  return { key, file };
}

/** <loc> values of a sitemap. */
export function sitemapLocs(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
}

/** True for a URL of a PUBLISHED page of this site: https, our host, the exact sitemap form (no query, fragment or
 *  credentials), not a page of a hidden language (seo/publication-scope.mjs — `scope` defaults to the live
 *  publication), not under NOT_PAGES, and a page path: ending in «/», or one of RU_ROOT_DOCUMENTS. */
export function isPublicSiteUrl(u, scope = scopeOf()) {
  let url;
  try { url = new URL(u); } catch { return false; }
  if (url.protocol !== 'https:' || url.host !== HOST || url.search || url.hash || url.username || url.password) return false;
  if (u !== url.href) return false; // no normalisation surprises: the sitemap form is the only accepted form
  const p = url.pathname;
  if (isHiddenLanguageUrl(u, scope)) return false;
  if (NOT_PAGES.some((x) => p.startsWith(x))) return false;
  return p.endsWith('/') || RU_ROOT_DOCUMENTS.includes(p);
}

/** URLs whose lastmod/hash moved between two seo/sitemap-lastmod.json states (or that are new). */
export function changedPages(baseState, headState) {
  if (!baseState || !baseState.pages || typeof baseState.pages !== 'object' || !headState || !headState.pages || typeof headState.pages !== 'object') {
    throw new Error('IndexNow: both lastmod states are required — refusing to guess (a lost base would send the whole site)');
  }
  const out = [];
  for (const [u, now] of Object.entries(headState.pages)) {
    const was = baseState.pages[u];
    if (!was || was.lastmod !== now.lastmod || was.hash !== now.hash) out.push(u);
  }
  return out.sort();
}

/* ------------------------------------------------------------------------ *
 * robots.txt — the groups for Yandex (or *, when Yandex has none); Allow/Disallow, longest match wins, Allow on a tie;
 * `*` and a trailing `$` as Yandex documents them.
 * ------------------------------------------------------------------------ */
export function robotsRules(text, agent = 'yandex') {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (cur && (field === 'allow' || field === 'disallow')) cur.rules.push({ allow: field === 'allow', path: value });
  }
  const own = groups.filter((g) => g.agents.includes(agent));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
}

function ruleMatches(path, pattern) {
  if (pattern === '') return false;
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp('^' + body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (anchored ? '$' : ''));
  return re.test(path);
}

export function robotsAllows(rules, u) {
  const path = new URL(u).pathname;
  let best = null;
  for (const r of rules) {
    if (!ruleMatches(path, r.path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return !best || best.allow;
}

/* ------------------------------------------------------------------------ *
 * A page's own statements: canonical and robots meta.
 * ------------------------------------------------------------------------ */
export function pageFacts(html) {
  const tags = String(html).match(/<(link|meta)\b[^>]*>/gi) || [];
  const attr = (t, n) => (new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`, 'i').exec(t) || [])[1];
  const canon = tags.find((t) => /^<link/i.test(t) && (attr(t, 'rel') || '').toLowerCase() === 'canonical');
  const robots = tags.filter((t) => /^<meta/i.test(t) && /^(robots|yandex)$/i.test(attr(t, 'name') || '')).map((t) => (attr(t, 'content') || '').toLowerCase());
  return { canonical: canon ? attr(canon, 'href') : null, noindex: robots.some((c) => /\b(noindex|none)\b/.test(c)) };
}

/** Repository path of a RU page URL: `/ru/` → ru/index.html, `/ru/esim/x/` → ru/esim/x/index.html, `/terms.html` → terms.html. */
export function repoPath(u) {
  const p = decodeURIComponent(new URL(u).pathname).replace(/^\//, '');
  return p === '' || p.endsWith('/') ? `${p}index.html` : p;
}

/**
 * A page's outgoing links inside the site: every <a href> (scripts left out), resolved against the page, without the
 * fragment, unique and sorted. Asset stamps, CSS and the like are not links, so they never make a page «changed» here.
 */
export function internalLinks(html, pageUrl) {
  const body = String(html).replace(/<script\b[\s\S]*?<\/script>/gi, '');
  const out = new Set();
  for (const m of body.matchAll(/<a\b[^>]*?\shref\s*=\s*"([^"]*)"/gi)) {
    let url;
    try { url = new URL(m[1].replace(/&amp;/g, '&'), pageUrl); } catch { continue; }
    if (url.protocol !== 'https:' || url.host !== HOST) continue;
    out.add(url.pathname + url.search);
  }
  return [...out].sort();
}

/**
 * The URLs of this deployment to send. `read(relPath)` returns a file of the deployed commit (or null); `readBase` the same
 * file of the previous deployed commit.
 *
 * A page is CHANGED when its seo/sitemap-lastmod.json entry moved (its content) OR — when `readBase` is given — when the set
 * of its links inside the site differs between the two commits. The second rule is for site-wide link changes: the footer
 * is chrome, stripped from the lastmod hash on purpose (a menu change must not re-date 200 pages), so a new footer link
 * moves no lastmod, yet every page carrying it now links somewhere new and is worth one recrawl. Only `<a href>` counts —
 * an asset stamp, a stylesheet or a script never sends a page. Each deployment is compared with the previous DEPLOYED
 * commit, so a change is sent once and never again.
 * Returns { send, skipped: [{url, why}], reason: {url: 'content' | 'links' | 'content+links'} }.
 */
//
// A HASH-RULE MIGRATION IS NOT A CONTENT CHANGE (P1-3, 2026-11-08). `node seo/build-sitemap.mjs --rehash-keep-dates`
// re-takes every hash under a new rule and keeps every date: the entry's hash moved, its lastmod did not, and the page
// says what it said. Without this, the one-off migration that took the Russian checkout window out of the hash would
// have sent all 199 country pages. `sameContent(before, after)` (the submit script passes contentHash of
// seo/build-sitemap.mjs, i.e. the DEPLOYED rule) decides it per page: same date, both files present and equal under the
// current rule → not sent, listed in `rehashed`. A same-day edit keeps its date too, but its files differ under the
// rule, so it is still sent. Without `sameContent` or `readBase` nothing changes.
export function selectUrls({ baseState, headState, sitemapXml, robotsTxt, read, readBase, sameContent, scope = scopeOf() }) {
  const locs = sitemapLocs(sitemapXml);
  const inSitemap = new Set(locs);
  const rules = robotsRules(robotsTxt);
  const reason = {};
  const rehashed = [];
  for (const u of changedPages(baseState, headState)) {
    const was = baseState.pages[u];
    if (was && was.lastmod === headState.pages[u].lastmod && typeof sameContent === 'function' && typeof readBase === 'function') {
      const before = readBase(repoPath(u));
      const after = read(repoPath(u));
      if (before != null && after != null && sameContent(before, after)) { rehashed.push(u); continue; }
    }
    reason[u] = 'content';
  }
  if (typeof readBase === 'function') {
    for (const u of locs) {
      if (!isPublicSiteUrl(u, scope)) continue;
      const before = readBase(repoPath(u));
      const after = read(repoPath(u));
      if (before == null || after == null) continue; // a new or removed page is the lastmod rule's business
      if (internalLinks(before, u).join('\n') !== internalLinks(after, u).join('\n')) reason[u] = reason[u] ? 'content+links' : 'links';
    }
  }
  const send = [];
  const skipped = [];
  for (const u of Object.keys(reason).sort()) {
    let why = null;
    if (!isPublicSiteUrl(u, scope)) why = 'not a public page of the site (hidden language, technical or not a page path)';
    else if (!inSitemap.has(u)) why = 'not in sitemap.xml';
    else if (!robotsAllows(rules, u)) why = 'disallowed by robots.txt';
    else {
      const html = read(repoPath(u));
      if (html == null) why = 'no page file at this commit';
      else {
        const f = pageFacts(html);
        if (f.noindex) why = 'noindex';
        else if (f.canonical !== u) why = `canonical is ${f.canonical || 'missing'}`;
      }
    }
    if (why) skipped.push({ url: u, why }); else send.push(u);
  }
  return { send, skipped, reason, rehashed };
}

/** Live re-check of one URL on production: 200 without a redirect, self canonical, no noindex (meta or header). */
export async function liveCheck(u, { fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(u, { redirect: 'manual', headers: { 'user-agent': 'magicesim-indexnow-check/1 (+https://magicesim.store/)' } });
  } catch (e) {
    return `network error (${e && e.code ? e.code : 'fetch failed'})`;
  }
  if (res.status !== 200) return `HTTP ${res.status}`;
  if (/\b(noindex|none)\b/i.test(res.headers.get('x-robots-tag') || '')) return 'X-Robots-Tag noindex';
  const f = pageFacts(await res.text());
  if (f.noindex) return 'noindex';
  if (f.canonical !== u) return `canonical is ${f.canonical || 'missing'}`;
  return null;
}

/* ------------------------------------------------------------------------ *
 * Submission. Never logs the key; the body is built here from validated URLs only.
 * ------------------------------------------------------------------------ */
const TRANSIENT = (s) => s === 429 || (s >= 500 && s <= 599);

export function buildBody(key, urls, scope = scopeOf()) {
  for (const u of urls) if (!isPublicSiteUrl(u, scope)) throw new Error(`IndexNow: refusing a URL that is not a public page: ${u}`);
  if (urls.length === 0) throw new Error('IndexNow: nothing to send');
  if (urls.length > BATCH_SIZE) throw new Error(`IndexNow: ${urls.length} URLs is more than BATCH_SIZE (${BATCH_SIZE}) in one POST`);
  return { host: HOST, key, keyLocation: `${ORIGIN}/${key}.txt`, urlList: urls };
}

/** Splits the run's URLs into batches of at most BATCH_SIZE, in order. */
export function batches(urls, size = BATCH_SIZE) {
  if (urls.length > MAX_URLS) throw new Error(`IndexNow: ${urls.length} URLs is more than MAX_URLS (${MAX_URLS}) — nothing sent`);
  const out = [];
  for (let i = 0; i < urls.length; i += size) out.push(urls.slice(i, i + size));
  return out;
}

/**
 * POSTs one batch, retrying only 429/5xx/network errors, never sleeping past `maxWaitMs`. Resolves to
 *   { outcome: 'accepted' | 'pending_key' | 'rejected' | 'gave_up', status, attempts, waitedMs }.
 */
export async function submit(key, urls, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, maxWaitMs = Infinity, scope = scopeOf() } = {}) {
  const body = JSON.stringify(buildBody(key, urls, scope));
  let attempts = 0;
  let waitedMs = 0;
  let last = null;
  for (;;) {
    attempts += 1;
    let status = null;
    let retryAfter = null;
    try {
      const res = await fetchImpl(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body });
      status = res.status;
      retryAfter = res.headers && res.headers.get ? res.headers.get('retry-after') : null;
    } catch (e) {
      status = null;
      last = `network error (${e && e.code ? e.code : 'fetch failed'})`;
    }
    if (status === 200) { log(`IndexNow: HTTP 200 — ${urls.length} URL(s) accepted (attempt ${attempts})`); return { outcome: 'accepted', status, attempts, waitedMs }; }
    if (status === 202) { log(`IndexNow: HTTP 202 — ${urls.length} URL(s) received, the key is awaiting verification (attempt ${attempts})`); return { outcome: 'pending_key', status, attempts, waitedMs }; }
    if (status !== null && !TRANSIENT(status)) {
      log(`IndexNow: HTTP ${status} — rejected, not retried (400 invalid body, 403 key not found or not matching, 422 URL/key invalid)`);
      return { outcome: 'rejected', status, attempts, waitedMs };
    }
    if (status !== null) last = `HTTP ${status}`;
    if (attempts > RETRY_DELAYS_MS.length) {
      log(`IndexNow: ${last} after ${attempts} attempt(s) — gave up on this batch`);
      return { outcome: 'gave_up', status, attempts, waitedMs };
    }
    let wait = RETRY_DELAYS_MS[attempts - 1];
    const ra = Number(retryAfter);
    if (Number.isFinite(ra) && ra > 0) wait = Math.min(Math.max(wait, ra * 1000), RETRY_AFTER_CAP_MS);
    if (waitedMs + wait > maxWaitMs) {
      log(`IndexNow: ${last} — the run's wait budget is spent, gave up on this batch after ${attempts} attempt(s)`);
      return { outcome: 'gave_up', status, attempts, waitedMs };
    }
    log(`IndexNow: ${last} — retry ${attempts} of ${RETRY_DELAYS_MS.length} in ${Math.round(wait / 1000)} s`);
    await sleep(wait);
    waitedMs += wait;
  }
}

/**
 * Sends the run's URLs batch by batch, in order. A failed batch never stops the next one; every batch's result is kept.
 * Resolves to { batches: [{ n, urls, outcome, status, attempts }], sent, failed, notSent } where `outcome` is a submit()
 * outcome or 'not_sent' (the wait budget ran out before the batch started).
 */
export async function submitBatches(key, urls, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, waitBudgetMs = WAIT_BUDGET_MS, size = BATCH_SIZE, scope = scopeOf() } = {}) {
  const parts = batches(urls, size);
  for (const p of parts) buildBody(key, p, scope); // every batch is valid before the first POST: nothing half-sent on our error
  let left = waitBudgetMs;
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const n = i + 1;
    if (i > 0) {
      if (BATCH_PAUSE_MS > left) {
        for (let j = i; j < parts.length; j += 1) out.push({ n: j + 1, urls: parts[j], outcome: 'not_sent', status: null, attempts: 0 });
        log(`IndexNow: the run's wait budget is spent — batches ${n}..${parts.length} not sent`);
        break;
      }
      await sleep(BATCH_PAUSE_MS);
      left -= BATCH_PAUSE_MS;
    }
    log(`IndexNow: batch ${n} of ${parts.length} — ${parts[i].length} URL(s)`);
    const r = await submit(key, parts[i], { fetchImpl, sleep, log, maxWaitMs: left, scope });
    left -= r.waitedMs;
    out.push({ n, urls: parts[i], outcome: r.outcome, status: r.status, attempts: r.attempts });
  }
  const count = (pred) => out.filter(pred).reduce((a, b) => a + b.urls.length, 0);
  return {
    batches: out,
    sent: count((b) => b.outcome === 'accepted' || b.outcome === 'pending_key'),
    failed: count((b) => b.outcome === 'rejected' || b.outcome === 'gave_up'),
    notSent: count((b) => b.outcome === 'not_sent'),
  };
}
