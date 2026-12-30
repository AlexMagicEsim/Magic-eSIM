// The template headline and lead of a RU country page — ONE source for the generator
// (seo/build-catalogue-pages.mjs) and for every test that checks what a page prints.
//
// A page without an authored headline / lead prints these. So does a page whose
// authored headline or lead the catalogue no longer bears out (seo/page-claims.mjs
// leaves it out, seo/suppressed-claims.json lists it): the template's own factual
// text takes its place — never the falsified sentence, never nothing.

export const templateHeadline = (nameRu) => `${nameRu} — eSIM для поездки`;
export const templateLead = (nameRu) => `${nameRu}. Мобильный интернет в поездке: eSIM устанавливается заранее по QR-коду, оплата в рублях российской картой или через СБП. Российская SIM остаётся в телефоне.`;
