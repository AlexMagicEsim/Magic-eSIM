'use strict';

/*
 * The Russian country pages, the /esim/ list and the guides on the shared
 * design system (RU↔EN design parity, PR 2), in a real browser at 390 and 320
 * (the projects) and at desktop width. The catalogue is the committed snapshot
 * (assets/catalog.json) served as the live API; Metrika is answered locally.
 * Nothing is bought: the «Выбрать тариф» link only leads to the landing.
 */

const { test, expect } = require('@playwright/test');
const { withLayout, defaultSnapshotRoute } = require('../helpers/assortment-layout.cjs');
// The backend sends the layout of every country page with each catalogue (assets/assortment-view.js); fixtures get
// the one it gives an unfiltered list, and the committed snapshot is served with it (test/helpers/assortment-layout.cjs).
test.beforeEach(async ({ context }) => { await defaultSnapshotRoute(context); });
const fs = require('fs');
const path = require('path');

const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'catalog.json'), 'utf8'));

async function open(page, url) {
  const st = { nonGet: 0, errors: [] };
  page.on('pageerror', (e) => st.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') st.errors.push(m.text()); });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => {
    const req = route.request();
    if (req.method() !== 'GET') { st.nonGet += 1; return route.abort(); }
    if (/\/api\/v1\/retail\/packages/.test(req.url())) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(withLayout({ status: 'success', data: CATALOG.packages })) });
    }
    return route.fulfill({ status: 204, body: '' });
  });
  await page.goto(url);
  return st;
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
async function axeViolations(page) {
  // measure the page at rest: an entrance (Expressive motion) may still be fading in, and axe reads a half-transparent text as low contrast
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 5000 });
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] }))
    .violations.map((v) => `${v.id}: ${v.nodes.length}`));
}

// The fold needs a page with MORE than six daily cards, and which page has that is the day's assortment (2026-12-18:
// Turkey fell to exactly six and this test went red though the fold was right). So the page is chosen from the catalogue
// the pages were built from (seo/catalogue-countries.json, the published layout's counts): Turkey while it qualifies,
// else the first page in slug order with all three blocks and more than six daily cards. Nothing else is relaxed.
const COUNTRIES = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'seo', 'catalogue-countries.json'), 'utf8')).countries;
const foldsDaily = (c) => !c.renders_nothing && c.local_count > 0 && c.regional_count > 0 && c.daily_count > 6;
const FOLD_PAGE = (() => {
  const tr = COUNTRIES.find((c) => c.slug === 'turkey');
  return tr && foldsDaily(tr) ? tr : COUNTRIES.filter(foldsDaily).sort((a, b) => a.slug.localeCompare(b.slug))[0];
})();

test('country page: local, regional, daily — the EN order (outside the SEO experiment), folded at six, with jump links', async ({ page }) => {
  expect(FOLD_PAGE, 'some country page has all three blocks and more than six daily cards').toBeTruthy();
  const st = await open(page, `/ru/esim/${FOLD_PAGE.slug}/`);
  await expect(page.locator('#dailyGrid .plan').first()).toBeVisible();
  const order = await page.evaluate(() => [...document.querySelectorAll('.plan-block:not([hidden])')].map((s) => s.id));
  expect(order).toEqual(['localBlock', 'regionalBlock', 'dailyBlock']);
  // Fold: 6 shown, the rest behind one button that opens them all.
  const daily = page.locator('#dailyGrid > .plan');
  const total = await daily.count();
  expect(total).toBeGreaterThan(6);
  expect(await page.locator('#dailyGrid > .plan:not([hidden])').count()).toBe(6);
  const more = page.locator('#dailyBlock .plan-more');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  expect(await page.locator('#dailyGrid > .plan:not([hidden])').count()).toBe(total);
  // Jump links: one per non-empty block, with its count.
  await expect(page.locator('.cp-jump')).toBeVisible();
  await expect(page.locator('.cp-jump a[href="#dailyBlock"] .n')).toHaveText(String(total));
  expect(await noOverflow(page)).toBe(true);
  expect(st.errors).toEqual([]);
  expect(st.nonGet).toBe(0);
});

test('a former SEO-experiment page has the EN order since 2026-10-24: local, regional, daily', async ({ page }) => {
  const st = await open(page, '/ru/esim/uae/');
  await expect(page.locator('#dailyGrid .plan').first()).toBeVisible();
  const order = await page.evaluate(() => [...document.querySelectorAll('.plan-block:not([hidden])')].map((s) => s.id));
  expect(order[0]).toBe('localBlock');
  expect(order.at(-1)).toBe('dailyBlock');
  expect(st.errors).toEqual([]);
});

test('country page: choosing a term moves the price, the term chip and the buy button', async ({ page }) => {
  await open(page, '/ru/esim/turkey/');
  const card = page.locator('#dailyGrid .daily-card').filter({ has: page.locator('.js-daily-term:nth-child(2)') }).first();
  const second = card.locator('.js-daily-term').nth(1);
  const days = await second.getAttribute('data-days');
  const price = await second.getAttribute('data-price');
  await second.click();
  await expect(second).toHaveAttribute('aria-checked', 'true');
  await expect(card.locator('.js-daily-days')).toContainText(days);
  expect((await card.locator('.js-daily-price').textContent()).replace(/\D/g, '')).toBe(price);
  await expect(card.locator('.js-buy')).toHaveAttribute('data-days', days);
  await expect(card.locator('.js-buy')).toHaveAttribute('data-price', price);
  // Since PR B the button opens the checkout on this page (test/e2e/ru-checkout.spec.js).
  await expect(card.locator('.js-buy')).toHaveText('Купить');
  expect(await card.locator('.js-buy').evaluate((b) => b.tagName)).toBe('BUTTON');
});

test('country page: «Покрытие и условия» opens the window and closes it', async ({ page }) => {
  await open(page, '/ru/esim/turkey/');
  const btn = page.locator('#localGrid .plan .js-coverage').first();
  await btn.click();
  await expect(page.locator('#coverageModal')).toBeVisible();
  await expect(page.locator('#covStart')).not.toHaveText('—');
  await page.locator('#coverageClose').click();
  await expect(page.locator('#coverageModal')).toBeHidden();
});

test('country page: one primary button per card, the rest is quiet', async ({ page }) => {
  await open(page, '/ru/esim/thailand/');
  await expect(page.locator('#localGrid .plan').first()).toBeVisible();
  const counts = await page.evaluate(() => [...document.querySelectorAll('.plan')].slice(0, 20)
    .map((c) => c.querySelectorAll('.btn:not(.btn-ghost)').length));
  expect(counts.every((n) => n === 1)).toBe(true);
});

test('/ru/esim/: search filters the list in place, and an empty result says so', async ({ page }) => {
  const st = await open(page, '/ru/esim/');
  const input = page.locator('#hubSearch');
  await expect(input).toBeVisible();
  await expect(input).toHaveClass(/ym-hide-content/);
  await input.fill('тур');
  await expect(page.locator('#hubList li:not([hidden])')).toHaveCount(await page.locator('#hubList li[data-name*="тур"]').count());
  await expect(page.locator('#hubPopular')).toBeHidden();
  await input.fill('zzzz');
  await expect(page.locator('#hubEmpty')).toBeVisible();
  await page.locator('#hubReset').click();
  await expect(page.locator('#hubEmpty')).toBeHidden();
  expect(await page.locator('#hubList li:not([hidden])').count()).toBeGreaterThanOrEqual(190);
  // Every row keeps its numbers: tariffs and the floor price.
  await expect(page.locator('#hubList li[data-slug="turkey"] .dest-meta')).toContainText(/тариф.* · от .*₽/);
  expect(await noOverflow(page)).toBe(true);
  expect(st.errors).toEqual([]);
});

test('guides: «На этой странице» anchors every section, nothing overflows', async ({ page }) => {
  for (const url of ['/ru/iphone.html', '/ru/esim/payment-rubles/']) {
    const st = await open(page, url);
    const ids = await page.evaluate(() => [...document.querySelectorAll('.g-toc a')].map((a) => a.getAttribute('href').slice(1)));
    expect(ids.length).toBeGreaterThan(2);
    for (const id of ids) expect(await page.locator(`#${id}`).count()).toBe(1);
    expect(await noOverflow(page)).toBe(true);
    expect(st.errors).toEqual([]);
  }
});

test('the mobile menu opens and carries the same links as the desktop bar', async ({ page }) => {
  await open(page, '/ru/esim/turkey/');
  const w = page.viewportSize().width;
  if (w >= 900) return;
  await page.locator('.mnav > summary').click();
  const links = await page.locator('.mnav-panel a').allTextContents();
  // The English menu's four items, in Russian (RU↔EN migration PR C), then English.
  expect(links).toEqual(['Направления', 'Как это работает', 'Проверка устройства', 'Инструкции', 'English']);
});

test.describe('axe on the Russian pages', () => {
  for (const url of ['/ru/esim/turkey/', '/ru/esim/', '/ru/iphone.html', '/ru/esim/payment-rubles/']) {
    test(`axe: ${url}`, async ({ page }) => {
      await open(page, url);
      if (url === '/ru/esim/turkey/') await expect(page.locator('#localGrid .plan').first()).toBeVisible();
      expect(await axeViolations(page)).toEqual([]);
    });
  }
});

test.describe('desktop width', () => {
  test.use({ viewport: { width: 1366, height: 900 } });
  test('country page and list at 1366: three columns of plans, no overflow, axe clean', async ({ page }) => {
    await open(page, '/ru/esim/turkey/');
    await expect(page.locator('#localGrid .plan').first()).toBeVisible();
    const cols = await page.evaluate(() => getComputedStyle(document.getElementById('localGrid')).gridTemplateColumns.split(' ').length);
    expect(cols).toBe(3);
    expect(await noOverflow(page)).toBe(true);
    expect(await axeViolations(page)).toEqual([]);
  });
});

// O2 (2026-11-20): a failed payment from the Mini App goes back to Telegram on that order; nothing on the page
// leads to the hidden Russian site, and the page makes no request of its own (a reload cannot pay twice).
test('/payment-failed.html from the Mini App: «Вернуться в Telegram» on this order, clean URL, no dead link', async ({ page }) => {
  const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-XYZ12';
  const local = [];
  page.on('request', (r) => { if (r.url().startsWith('http://127.0.0.1') && r.resourceType() === 'fetch') local.push(r.url()); });
  const st = await open(page, `/payment-failed.html?token=${token}&src=tma`);
  const back = page.locator('#pfBack');
  await expect(back).toHaveText('Вернуться в Telegram');
  await expect(back).toHaveAttribute('href', `https://t.me/magicesim_bot?startapp=o_${token.slice(-6)}`);
  expect(page.url()).not.toContain(token);
  expect(page.url()).not.toContain('src=');
  const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
  for (const h of hrefs) expect(h, h).toMatch(/^(https:\/\/t\.me\/magicesim(_bot\?startapp(=o_[A-Za-z0-9_-]{6})?)?|\/ru\/(iphone|android)\.html|mailto:support@magicesim\.store)$/);
  await page.reload();
  await expect(back).toHaveText('Открыть Magic eSIM в Telegram');   // the reload forgot the ref, nothing else happens
  expect(local).toEqual([]);
  expect(st.nonGet).toBe(0);
  expect(st.errors).toEqual([]);
});

test('/payment-failed.html from the website: the plain Mini App entry', async ({ page }) => {
  const st = await open(page, '/payment-failed.html?token=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-XYZ12');
  await expect(page.locator('#pfBack')).toHaveText('Открыть Magic eSIM в Telegram');
  await expect(page.locator('#pfBack')).toHaveAttribute('href', 'https://t.me/magicesim_bot?startapp');
  expect(st.errors).toEqual([]);
});

test.describe('the service pages', () => {
  for (const url of ['/payment-failed.html', '/payment-success.html', '/privacy.html', '/terms.html']) {
    test(`${url}: axe 0, no overflow, the shared chrome`, async ({ page }) => {
      const st = await open(page, url);
      await expect(page.locator('header.site-header')).toBeVisible();
      await expect(page.locator('footer.site-footer')).toBeAttached();
      expect(await noOverflow(page)).toBe(true);
      expect(await axeViolations(page)).toEqual([]);
      expect(st.errors).toEqual([]);
      expect(st.nonGet).toBe(0);
    });
  }
});

test('country page: the checkout window opened from a card passes axe and fits the screen', async ({ page }) => {
  const st = await open(page, '/ru/esim/turkey/');
  await page.locator('#localGrid .plan .js-buy').first().click();
  await expect(page.locator('#checkoutModal')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  expect(await axeViolations(page)).toEqual([]);
  expect(st.nonGet).toBe(0);
});
