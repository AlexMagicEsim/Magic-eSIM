'use strict';

/*
 * The Russian checkout (assets/ru-checkout.js), driven in a real browser on a
 * country page — where it opens since RU↔EN migration PR B (the home lost its
 * catalogue and checkout in PR C). It pins what the checkout SENDS and DECIDES,
 * so moving it (PR A, B, C) cannot change the payment flow unseen:
 *   - the order body: package, term, email, terms, method, promo, idempotency
 *     key, attribution — and nothing else;
 *   - the idempotency rule: the same intent keeps its key across a retry (and
 *     across the fallback road), a changed intent gets a new one;
 *   - the promo quote body; a typed-but-unapplied promo and a missing consent
 *     are refused before anything is sent;
 *   - a card shown from the cached catalogue is confirmed against the live API,
 *     and a price change is shown before paying;
 *   - the hand-off to Platega.
 * Nothing leaves the machine: the API is answered here, the Platega page is a
 * stub, Metrika is stubbed. No real order, no real payment.
 */

const { test, expect } = require('@playwright/test');
const { withLayout, defaultSnapshotRoute } = require('../helpers/assortment-layout.cjs');
// The backend sends the layout of every country page with each catalogue (assets/assortment-view.js); fixtures get
// the one it gives an unfiltered list, and the committed snapshot is served with it (test/helpers/assortment-layout.cjs).
test.beforeEach(async ({ context }) => { await defaultSnapshotRoute(context); });

// The Russian home is the Russian browser's «/»: any other browser language is sent on by assets/lang-route.js
// (owner, 2026-10-23; test/e2e/lang-route.spec.js covers that).
test.use({ locale: 'ru-RU' });
const fs = require('fs');
const path = require('path');

const CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'catalog.json'), 'utf8'));
const PATH = '/ru/esim/turkey/';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function open(page, opts = {}) {
  const st = { posts: [], liveAllowed: !opts.liveFails, orderCalls: 0, platega: [], goals: [], catalogue: [] };
  await page.exposeBinding('__goal', (src, g) => st.goals.push(g));
  await page.addInitScript(() => { window.ym = function (id, kind, goal) { if (kind === 'reachGoal') window.__goal(goal); }; });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => {
    const req = route.request(); const url = new URL(req.url());
    const cors = { 'access-control-allow-origin': '*' };
    if (/platega\.io$/.test(url.host)) { st.platega.push(url.href); return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>stub</p>' }); }
    if (url.pathname === '/api/v1/retail/packages') {
      st.catalogue.push(url.searchParams.get('country'));
      if (!st.liveAllowed) return route.abort();
      // liveFails: the cards come from the cache, and the API that answers the
      // confirmation has every price 50 ₽ up (term_prices too) — or, with
      // `confirmSame`, exactly the cached prices.
      const up = (p) => ({ ...p, price: p.price + 50,
        ...(Array.isArray(p.term_prices) ? { term_prices: p.term_prices.map((t) => ({ ...t, price: t.price + 50 })) } : {}) });
      const data = opts.liveFails && !opts.confirmSame ? CATALOG.packages.map(up) : CATALOG.packages;
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(withLayout({ status: 'success', data })) });
    }
    if (req.method() === 'POST') {
      st.posts.push({ host: url.host, path: url.pathname, body: JSON.parse(req.postData() || 'null') });
      if (url.pathname === '/api/v1/retail/promo/quote') {
        return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ valid: true, code: 'WELCOME10', discount: 35, final: 315, original: 350 }) });
      }
      if (url.pathname === '/api/v1/public/retail-orders') {
        st.orderCalls += 1;
        if (st.orderCalls <= (opts.orderFails || 0)) return route.fulfill({ status: 503, contentType: 'application/json', headers: cors, body: '{"error":"TEMP"}' });
        return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ redirect_url: 'https://pay.platega.io/e2e-stub', public_order_token: 'E2eFakeToken_abcdefghijklmnop123456' }) });
      }
      return route.fulfill({ status: 404, body: '' });
    }
    return route.fulfill({ status: 204, body: '' });
  });
  await page.goto(opts.path || PATH);
  return st;
}
const orders = (st) => st.posts.filter((p) => p.path === '/api/v1/public/retail-orders');
// The country page renders its own country's plans; nothing to pick.
async function pickTurkey(page) {
  await expect(page.locator('#localGrid .plan').first()).toBeVisible();
}
async function openFirstLocal(page) {
  const btn = page.locator('#localGrid .plan .js-buy').first();
  const pkg = await btn.getAttribute('data-package-id');
  await btn.click();
  await expect(page.locator('#checkoutModal')).toBeVisible();
  return pkg;
}
async function fill(page, email = 'buyer@example.com') {
  await page.locator('#coEmail').fill(email);
  await page.locator('#coConsent').check();
}

test('SBP: one order body, exactly these fields, then the hand-off to Platega', async ({ page }) => {
  const st = await open(page);
  await pickTurkey(page);
  const pkg = await openFirstLocal(page);
  await fill(page, '  Buyer@Example.com ');
  await page.locator('#coPay').click();
  await expect.poll(() => st.platega.length).toBeGreaterThan(0);
  const [o] = orders(st);
  expect(Object.keys(o.body).sort()).toEqual(['attribution', 'email', 'idempotency_key', 'package_id', 'payment_type', 'termsAccepted']);
  expect(o.body).toMatchObject({ package_id: pkg, email: 'Buyer@Example.com', termsAccepted: true, payment_type: 'sbp' });
  expect(o.body.idempotency_key).toMatch(UUID);
  expect(o.body.attribution).toEqual({ entry: PATH });
  expect(st.platega[0]).toBe('https://pay.platega.io/e2e-stub');
  for (const g of ['country_tariff_click', 'tariff_buy_click', 'checkout_open', 'payment_sbp_click', 'payment_redirect']) expect(st.goals).toContain(g);
  expect(page.url()).not.toContain('?country=');              // no hop to the home
});

test('card + promo: the quote body, then an order with the code only — the server prices it', async ({ page }) => {
  const st = await open(page);
  await pickTurkey(page);
  const pkg = await openFirstLocal(page);
  await fill(page);
  await page.locator('#coMethodCard').click();
  await page.locator('#coPromoInput').fill('welcome10');
  await page.locator('#coPromoApply').click();
  await expect.poll(() => st.goals).toContain('promo_apply_success');
  await page.locator('#coPay').click();
  await expect.poll(() => st.platega.length).toBeGreaterThan(0);
  const quote = st.posts.find((p) => p.path === '/api/v1/retail/promo/quote');
  expect(quote.body).toEqual({ promo_code: 'WELCOME10', package_id: pkg, payment_type: 'card', email: 'buyer@example.com' });
  const [o] = orders(st);
  expect(o.body).toMatchObject({ package_id: pkg, payment_type: 'card', promo_code: 'WELCOME10' });
  expect(o.body).not.toHaveProperty('price');
  expect(o.body).not.toHaveProperty('amount');
});

test('a daily plan carries the chosen term, and only that', async ({ page }) => {
  const st = await open(page);
  await pickTurkey(page);
  const card = page.locator('#dailyGrid .daily-card').filter({ has: page.locator('.js-daily-term:nth-child(2)') }).first();
  const second = card.locator('.js-daily-term').nth(1);
  const days = await second.getAttribute('data-days');
  await second.click();
  await card.locator('.js-buy').click();
  await fill(page);
  await page.locator('#coPay').click();
  await expect.poll(() => st.platega.length).toBeGreaterThan(0);
  expect(orders(st)[0].body.days).toBe(days);
});

test('the same intent keeps its key across both roads and a retry', async ({ page }) => {
  const st = await open(page, { orderFails: 2 });
  await pickTurkey(page);
  await openFirstLocal(page);
  await fill(page);
  await page.locator('#coPay').click();                       // primary 503 → fallback 503
  await expect.poll(() => orders(st).length).toBe(2);
  await expect(page.locator('#coError')).toBeVisible();
  await page.locator('#coPay').click();                       // same intent → same key
  await expect.poll(() => st.platega.length).toBeGreaterThan(0);
  const keys = orders(st).map((o) => o.body.idempotency_key);
  expect(new Set(keys).size).toBe(1);
  expect(new Set(orders(st).map((o) => o.host)).size).toBe(2);  // both roads were used
});

test('a changed intent (another payment method) gets a new key', async ({ page }) => {
  const st2 = await open(page, { orderFails: 2 });
  await pickTurkey(page);
  await openFirstLocal(page);
  await fill(page);
  await page.locator('#coPay').click();
  await expect.poll(() => orders(st2).length).toBe(2);
  await page.locator('#coMethodCard').click();                 // a different intent
  await page.locator('#coPay').click();
  await expect.poll(() => st2.platega.length).toBeGreaterThan(0);
  const k = orders(st2).map((o) => o.body.idempotency_key);
  expect(k[0]).toBe(k[1]);
  expect(k[2]).not.toBe(k[0]);
});

test('a typed but unapplied promo, and a missing consent, are refused before anything is sent', async ({ page }) => {
  const st = await open(page);
  await pickTurkey(page);
  await openFirstLocal(page);
  await page.locator('#coEmail').fill('buyer@example.com');
  await page.locator('#coPay').click();
  await expect(page.locator('#coError')).toContainText('согласие');
  await page.locator('#coConsent').check();
  await page.locator('#coPromoInput').fill('WELCOME10');
  await page.locator('#coPay').click();
  await expect(page.locator('#coError')).toContainText('Промокод введён, но не применён');
  expect(orders(st)).toEqual([]);
});

test('a card from the cached catalogue is confirmed against the live API, and a price change is shown', async ({ page }) => {
  test.setTimeout(60_000);
  const st = await open(page, { liveFails: true });
  await page.waitForTimeout(9000);                             // every live retry fails: the cards come from the cache
  await pickTurkey(page);
  const btn = page.locator('#localGrid .plan .js-buy').first();
  const cached = Number(await btn.getAttribute('data-price'));
  st.liveAllowed = true;                                       // the network is back for the confirmation
  await btn.click();
  await expect(page.locator('#checkoutModal')).toBeVisible();
  await expect(page.locator('#coPrice')).toHaveText(`${(cached + 50).toLocaleString('ru-RU')} ₽`);
  await expect(page.locator('#coError')).toContainText('Цена этого тарифа изменилась');
  expect(orders(st)).toEqual([]);
});

// A PER_DAY plan's card carries the price of the TERM the buyer picked (the
// ladder), while the package's `price` is the rate of ONE day. The confirmation
// of a cached card must compare the term with the term — never the term with the
// day rate (2026-11-03: it did, so an unchanged price read as «changed» and the
// checkout opened with the one-day rate as the amount for the whole term).
async function openCachedDailyTerm(page, opts) {
  test.setTimeout(60_000);
  const st = await open(page, { liveFails: true, ...opts });
  await page.waitForTimeout(9000);                             // every live retry fails: the cards come from the cache
  await pickTurkey(page);
  const card = page.locator('#dailyGrid .daily-card').filter({ has: page.locator('.js-daily-term:nth-child(3)') }).first();
  const term = card.locator('.js-daily-term').nth(2);
  await term.click();
  const days = await term.getAttribute('data-days');
  const buy = card.locator('.js-buy');
  const id = await buy.getAttribute('data-package-id');
  const pkg = CATALOG.packages.find((p) => p.package_id === id);
  const termPrice = pkg.term_prices.find((t) => String(t.days) === days).price;
  expect(pkg.daily_term_mode, 'a PER_DAY plan').toBe('PER_DAY');
  expect(Number(await buy.getAttribute('data-price')), 'the card carries the term price').toBe(termPrice);
  expect(termPrice, 'the term is not the day rate').not.toBe(pkg.price);
  st.liveAllowed = true;                                       // the network is back for the confirmation
  await buy.click();
  await expect(page.locator('#checkoutModal')).toBeVisible();
  return { st, days, termPrice, pkg };
}

test('a cached PER_DAY card whose price did not change opens with the term price and no «price changed»', async ({ page }) => {
  const { st, days, termPrice } = await openCachedDailyTerm(page, { confirmSame: true });
  await expect(page.locator('#coPrice')).toHaveText(`${termPrice.toLocaleString('ru-RU')} ₽`);
  await expect(page.locator('#coDays')).toHaveText(`${days} дн.`);
  await expect(page.locator('#coError')).toBeHidden();
  await fill(page);
  await page.locator('#coPay').click();
  await expect.poll(() => st.platega.length).toBeGreaterThan(0);
  expect(orders(st)[0].body.days).toBe(days);
});

test('a cached PER_DAY card whose term price moved shows the new TERM price, old against new', async ({ page }) => {
  const { days, termPrice } = await openCachedDailyTerm(page, {});
  await expect(page.locator('#coPrice')).toHaveText(`${(termPrice + 50).toLocaleString('ru-RU')} ₽`);
  await expect(page.locator('#coDays')).toHaveText(`${days} дн.`);
  await expect(page.locator('#coError')).toContainText(`было ${termPrice.toLocaleString('ru-RU')} ₽, актуальная — ${(termPrice + 50).toLocaleString('ru-RU')} ₽`);
});

test('the country page asks the API for its own country — the view and the pre-checkout check alike', async ({ page }) => {
  test.setTimeout(60_000);
  const live = await open(page);
  await pickTurkey(page);
  expect(live.catalogue.length, 'one request for the view').toBeGreaterThan(0);
  expect(new Set(live.catalogue)).toEqual(new Set(['TR']));
  await page.close();
});

test('from a cached card the pre-checkout check asks for the page country too', async ({ page }) => {
  const { st } = await openCachedDailyTerm(page, { confirmSame: true });
  expect(st.catalogue.filter((c) => c !== 'TR'), 'no whole-catalogue request').toEqual([]);
});

/* ---- the window works at any depth ---------------------------------------- */

test('the payment icons load on a country page (absolute paths)', async ({ page }) => {
  await open(page);
  await page.locator('#localGrid .plan .js-buy').first().click();
  await page.locator('#coMethodCard').click();
  // The click swaps the pay button's icon (#coPayIco → mir.svg): a NEW load starts at that moment. Each icon is read
  // when its own load has ended — decode() resolves once the image is usable and rejects if it is broken — never
  // mid-load (2026-12-26 run 51925374988: checked 6 ms after mir.svg's 200, before it was decoded).
  await expect(page.locator('#coPayIco')).toHaveAttribute('src', '/assets/payment/mir.svg');
  const icons = await page.evaluate(() => Promise.all([...document.querySelectorAll('#checkoutModal img.pay-ico')].map((i) =>
    i.decode().then(() => ({ src: i.getAttribute('src'), ok: i.naturalWidth > 0 }), () => ({ src: i.getAttribute('src'), ok: false })))));
  expect(icons.length).toBe(3);
  expect(icons.filter((i) => !i.ok)).toEqual([]);
});

test('the home opens no checkout: it links to the country page, which does', async ({ page }) => {
  const st = await open(page, { path: '/ru/' });
  await expect(page.locator('#checkoutModal')).toHaveCount(0);
  await page.locator('#popular a.dest-tile[data-country="TR"]').click();
  await expect(page).toHaveURL(/\/ru\/esim\/turkey\/$/);
  await expect(page.locator('#localGrid .plan .js-buy').first()).toBeVisible();
  expect(st.posts).toEqual([]);
});
