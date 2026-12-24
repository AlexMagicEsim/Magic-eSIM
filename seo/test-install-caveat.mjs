// Every built RU country page carries the start-of-term caveat exactly when a card it shows starts
// «после установки eSIM» (seo/install-caveat.mjs). This is the proof behind the authored checks accepting the
// template's caveat as printed on the page (seo/content-review.mjs catalogueProblems): it is read from the
// committed HTML, built from the same catalogue as seo/fact-sheets.json (CI restores that pair).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WHY_ITEM_DEFAULT, WHY_ITEM_CAVEAT, STEP_DEFAULT, STEP_CAVEAT, INSTALL_CAVEAT_TEXT, ACTIVATION_AT_INSTALL } from './install-caveat.mjs';
import { checkActivationSafety } from './content-review.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHEETS = JSON.parse(readFileSync(join(ROOT, 'seo/fact-sheets.json'), 'utf8')).sheets;
const startsOnInstall = (sheet) => (sheet.activation_policies || []).some((a) => ACTIVATION_AT_INSTALL.includes(a));

/** What a built page gets wrong about the caveat, given whether its cards start at installation. */
export function caveatProblems(html, installs) {
  const p = [];
  // Whole list items: the plain step is the first sentence of the caveat step.
  const li = (x) => `<li>${x}</li>`;
  const [why, step] = (installs ? [WHY_ITEM_CAVEAT, STEP_CAVEAT] : [WHY_ITEM_DEFAULT, STEP_DEFAULT]).map(li);
  const [notWhy, notStep] = (installs ? [WHY_ITEM_DEFAULT, STEP_DEFAULT] : [WHY_ITEM_CAVEAT, STEP_CAVEAT]).map(li);
  if (!html.includes(why)) p.push(installs ? 'нет оговорки в «Что даёт eSIM»' : 'нет обычного пункта «Интернет с прилёта»');
  if (!html.includes(step)) p.push(installs ? 'нет оговорки в «Как подключить»' : 'нет обычного шага «Отсканируйте его дома»');
  if (html.includes(notWhy) || html.includes(notStep)) p.push('напечатан вариант для другого каталога');
  return p;
}

test('every country page prints the caveat exactly when one of its cards starts at installation', () => {
  const bad = [];
  let withCaveat = 0;
  let checked = 0;
  for (const [slug, sheet] of Object.entries(SHEETS)) {
    const f = join(ROOT, `ru/esim/${slug}/index.html`);
    if (!existsSync(f)) continue;
    checked++;
    const installs = startsOnInstall(sheet);
    if (installs) withCaveat++;
    for (const m of caveatProblems(readFileSync(f, 'utf8'), installs)) bad.push(`${slug}: ${m}`);
  }
  assert.ok(checked >= 190, `проверено ${checked} страниц стран`);
  assert.deepEqual(bad, [], bad.join('\n'));
  assert.ok(withCaveat > 0, 'ни у одной страны нет тарифа «после установки eSIM» — проверка оговорки ничего не проверила бы');
});

test('the rule can fail: a page with such a card and the plain template, or the caveat without the card', () => {
  const plain = `<li>${WHY_ITEM_DEFAULT}</li><li>${STEP_DEFAULT}</li>`;
  const caveat = `<li>${WHY_ITEM_CAVEAT}</li><li>${STEP_CAVEAT}</li>`;
  assert.ok(caveatProblems(plain, true).length > 0);
  assert.ok(caveatProblems(caveat, false).length > 0);
  assert.deepEqual(caveatProblems(plain, false), []);
  assert.deepEqual(caveatProblems(caveat, true), []);
});

test('the caveat is what the authored check accepts — and the authored check still fires without it', () => {
  const sheet = { activation_policies: ['installation', 'unknown'] };
  const early = { lead: 'Профиль лучше установить дома заранее.' };
  assert.ok(checkActivationSafety(early, sheet).length > 0, 'без оговорки шаблона — замечание');
  assert.deepEqual(checkActivationSafety(early, sheet, { printed: [INSTALL_CAVEAT_TEXT] }), []);
  assert.match(INSTALL_CAVEAT_TEXT, /после установки eSIM/);
});
