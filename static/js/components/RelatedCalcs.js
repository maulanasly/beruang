import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';
import { followLink, localize } from '../router.js';

// Next-step funnel: three neighbours per tool (the nav already lists every
// calculator, so repeating all eight here was a card wall, not guidance).
const L = {
    mf: { path: '/kalkulator/reksa-dana', titleKey: 'related.toMf', descKey: 'related.toMfDesc' },
    st: { path: '/kalkulator/saham', titleKey: 'related.toStocks', descKey: 'related.toStocksDesc' },
    td: { path: '/kalkulator/deposito', titleKey: 'related.toDeposits', descKey: 'related.toDepositsDesc' },
    ev: { path: '/kalkulator/mobil-listrik', titleKey: 'related.toEv', descKey: 'related.toEvDesc' },
    rb: { path: '/kalkulator/sewa-vs-beli', titleKey: 'related.toRentBuy', descKey: 'related.toRentBuyDesc' },
    fl: { path: '/kalkulator/bunga-flat', titleKey: 'related.toFlatLoan', descKey: 'related.toFlatLoanDesc' },
    db: { path: '/kalkulator/lunas-utang', titleKey: 'related.toDebt', descKey: 'related.toDebtDesc' },
    rt: { path: '/kalkulator/dana-pensiun', titleKey: 'related.toRetire', descKey: 'related.toRetireDesc' },
    bd: { path: '/kalkulator/obligasi', titleKey: 'related.toBonds', descKey: 'related.toBondsDesc' },
};
const LINKS = {
    'mutual-funds': [L.st, L.td, L.rt],
    'stocks': [L.mf, L.bd, L.rt],
    'term-deposits': [L.bd, L.mf, L.rt],
    'ev': [L.fl, L.db, L.rb],
    'rent-buy': [L.fl, L.rt, L.db],
    'retire': [L.mf, L.td, L.bd],
    'debt-payoff': [L.fl, L.rb, L.rt],
    'flat-loan': [L.db, L.ev, L.rb],
    'bonds': [L.td, L.st, L.rt],
};
// Portfolio rolls up only these three ledgers.
const PORTFOLIO_FED = new Set(['mutual-funds', 'stocks', 'term-deposits']);

export function RelatedCalcs({ current, settings }) {
    const locale = settings.locale;
    const links = LINKS[current] || [];
    if (!links.length) return html``;
    const go = (e, path) => followLink(e, path);
    // Plain rows, not nested cards: these are links, not content blocks.
    return html`<section class="related" aria-label=${t(locale, 'related.title')}>
        <h2 class="smallcaps related__title">${t(locale, 'related.title')}</h2>
        <div class="related__list">
            ${links.map(l => {
                const to = localize(l.path, locale);
                return html`<a class="related__row" href=${to} onClick=${e => go(e, to)}>
                    <span class="related__name">${t(locale, l.titleKey)}</span>
                    <span class="muted related__desc">${t(locale, l.descKey)}</span>
                </a>`;
            })}
        </div>
        ${PORTFOLIO_FED.has(current) && html`<p class="related__portfolio"><a href="/portofolio" onClick=${e => go(e, '/portofolio')}>${t(locale, 'related.portfolioLink')}</a></p>`}
    </section>`;
}
