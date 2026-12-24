// The start-of-term caveat the COUNTRY PAGE TEMPLATE prints by itself (seo/build-catalogue-pages.mjs, block
// «Перед покупкой») whenever a card the page shows starts counting «после установки eSIM».
//
// Why (2026-12-24, SEO refresh red at 12:01): the template advised «Тариф куплен и установлен до вылета» and
// «Отсканируйте его дома по Wi-Fi» on EVERY country page, whatever its cards said, and 20 authored profiles
// advise installing early too. The catalogue moves at every sync: the moment a provider puts one card that
// starts at installation on such a page (Maldives Plus 7 GB, 12:00 sync), the page's own advice burns that
// card, and the gates — rightly — stopped the refresh until a person rewrote a page. Now the page carries the
// caveat whenever, and only when, it shows such a card: true by construction, at every refresh, with nobody
// rewriting anything. The sentences are conditional («если … написано»), so they stay true while the card
// is withdrawn and returns. seo/test-install-caveat.mjs holds every built page to it.
//
// The authored checks (seo/content-review.mjs checkActivationSafety, seo/test-legacy-pages.mjs) are NOT
// loosened: they still require a «после установки» caveat on any page that advises installing early while one
// of its cards starts at installation — the template's caveat is that caveat, printed on that page.

export const INSTALL_CAVEAT_ROW = 'в строке «Начало срока» окна «Покрытие и условия»';

/** The «Что даёт eSIM» item, as HTML. */
export const WHY_ITEM_DEFAULT = '<b>Интернет с прилёта.</b> Тариф куплен и установлен до вылета — по прилёте достаточно включить передачу данных.';
export const WHY_ITEM_CAVEAT = '<b>Интернет с прилёта.</b> Тариф покупают до вылета и, если у него '
  + `${INSTALL_CAVEAT_ROW} не написано «после установки eSIM», заранее устанавливают — по прилёте достаточно включить передачу данных.`;

/** The third «Как подключить» step, as HTML. */
export const STEP_DEFAULT = 'Отсканируйте его дома по Wi-Fi: <a href="/ru/esim/activation-before-travel/">как установить до вылета</a>.';
export const STEP_CAVEAT = 'Отсканируйте его дома по Wi-Fi: <a href="/ru/esim/activation-before-travel/">как установить до вылета</a>. '
  + `Если ${INSTALL_CAVEAT_ROW} у тарифа написано «после установки eSIM», срок пойдёт от установки — такой профиль ставят непосредственно перед поездкой.`;

/** The caveat as plain text — what a reader sees, and what the authored checks are given as printed on the page. */
export const INSTALL_CAVEAT_TEXT = STEP_CAVEAT.replace(/<[^>]+>/g, '');

export const ACTIVATION_AT_INSTALL = ['installation', 'upon_installation'];
