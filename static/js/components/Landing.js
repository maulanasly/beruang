import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';
import { followLink, localize } from '../router.js';
import { SAMPLE_MF, SAMPLE_STOCKS, SAMPLE_TD } from '../store.js';
import { buildShareUrl } from '../share.js';
import { HeroCalc } from './HeroCalc.js';
import { ConceptBand } from './HomeVisuals.js';
import { CaseIcon } from './Icons.js';

// One canonical discovery surface: grouped rows, one per calculator.
// Every entry ships a worked sample plus a blank path; the chips above are
// the same tools phrased as questions.
const GROUPS = [
    {
        labelKey: 'home.groupInvest',
        items: [
            { route: 'mutual-funds', path: '/kalkulator/reksa-dana', titleKey: 'home.calcMfTitle', descKey: 'home.calcMfDesc', sample: () => ({ entries: SAMPLE_MF }) },
            { route: 'stocks', path: '/kalkulator/saham', titleKey: 'home.calcStocksTitle', descKey: 'home.calcStocksDesc', sample: () => ({ entries: SAMPLE_STOCKS }) },
            { route: 'term-deposits', path: '/kalkulator/deposito', titleKey: 'home.calcTdTitle', descKey: 'home.calcTdDesc', sample: () => ({ entries: SAMPLE_TD.entries }) },
            {
                route: 'bonds', path: '/kalkulator/obligasi', titleKey: 'home.calcBondsTitle', descKey: 'home.calcBondsDesc',
                sample: () => ({ inputs: { nominal: 10000000, coupon_annual: 6.9, tenor_months: 36, price_pct: 100, tax_rate: 10, rates_pct: 1 } }),
            },
        ],
    },
    {
        labelKey: 'home.groupCredit',
        items: [
            {
                route: 'flat-loan', path: '/kalkulator/bunga-flat', titleKey: 'home.flatTitle', descKey: 'home.flatDesc',
                sample: () => ({ inputs: { price: 150000000, down_payment: 30000000, flat_rate_annual: 5, tenor_months: 35, upfront_fees: 1500000, rates_pct: 1 } }),
            },
            {
                route: 'debt-payoff', path: '/kalkulator/lunas-utang', titleKey: 'home.debtTitle', descKey: 'home.debtDesc',
                sample: () => ({
                    inputs: {
                        debts: [
                            { name: 'Paylater', balance: 12000000, annual_rate: 36, rate_kind: 'effective', tenor_months: '', min_payment: 1000000, accepts_extra: true },
                            { name: 'Kartu kredit', balance: 8000000, annual_rate: 21, rate_kind: 'effective', tenor_months: '', min_payment: 400000, accepts_extra: true },
                            { name: 'Motor', balance: 14750000, annual_rate: '', rate_kind: 'installment', tenor_months: 17, min_payment: 967000, accepts_extra: false },
                        ],
                        extra_payment: 1000000, rates_pct: 1,
                    },
                }),
            },
        ],
    },
    {
        labelKey: 'home.groupCompare',
        items: [
            {
                route: 'ev', path: '/kalkulator/mobil-listrik', titleKey: 'home.evTitle', descKey: 'home.evDesc',
                sample: () => ({
                    inputs: {
                        own_years: 5, km_per_month: 1500, province: 'dki', pkb_rate_pct: 2, opsen_pct: 66,
                        price_ice: 250000000, body_ice: 'minibus', fuel_price_per_liter: 15950, fuel_km_per_liter: 12,
                        service_ice_per_month: 250000, five_year_fee_ice: 300000, resale_ice: '', njkb_ice: '', tax_ice_per_year: '',
                        price_ev: 300000000, body_ev: 'minibus', battery_kwh: 50, electricity_price_per_kwh: 1699.53, ev_kwh_per_100km: 15,
                        public_share_pct: 20, public_price_per_kwh: 2466.78, charging_loss_pct: 12,
                        service_ev_per_month: 150000, five_year_fee_ev: 300000, resale_ev: '', ev_pkb_discount_pct: 100, njkb_ev: '', tax_ev_per_year: '',
                    },
                }),
            },
            {
                route: 'rent-buy', path: '/kalkulator/sewa-vs-beli', titleKey: 'home.rentBuyTitle', descKey: 'home.rentBuyDesc',
                sample: () => ({
                    inputs: {
                        house_price: 800000000, down_payment: 160000000, dp_mode: 'amount', dp_percent: 20,
                        mortgage_rate_annual: 5, fixed_years: 3, rate_steps: [], floating_rate_annual: 11, new_home_vat: '',
                        tenor_years: 20, rent_per_month: 3000000, other_buy_costs_per_month: 500000,
                        stay_years: 10, home_appreciation_annual: 2, inflation_annual: 3, rent_growth_annual: 3, other_growth_annual: 3, invest_return_annual: 8,
                        closing_costs: '', selling_cost_rate: 5, wait_years: 0, gross_monthly_income: 0, rates_pct: 1,
                    },
                }),
            },
            {
                route: 'retire', path: '/kalkulator/dana-pensiun', titleKey: 'home.retireTitle', descKey: 'home.retireDesc',
                sample: () => ({
                    inputs: {
                        years_to_retire: 20, monthly_need_today: 10000000, inflation_annual: 4, invest_return_annual: 8,
                        current_savings: 100000000, withdrawal_rate: 4, current_monthly_invest: 2000000, rates_pct: 1,
                    },
                }),
            },
        ],
    },
];

// Trust badges point at the specific FAQ or method section that backs them.
const TRUST = [
    ['home.trustLocal', '#faq-server'],
    ['home.trustExact', '#method'],
    ['home.trustAdvice', '#faq-advice'],
];
const FAQS = [
    ['faq-server', 'home.faq1q', 'home.faq1a'],
    ['faq-xirr', 'home.faq2q', 'home.faq2a'],
    ['faq-prices', 'home.faq3q', 'home.faq3a'],
    ['faq-advice', 'home.faq4q', 'home.faq4a'],
    ['faq-start', 'home.faq5q', 'home.faq5a'],
];

// The whole row opens the worked example (stretched link); "Start blank"
// is the one quiet secondary path. Nine filled pills flattened hierarchy.
function calcRow(item, go, goUrl, locale) {
    // Both links point at the page in the current UI language.
    const share = new URL(buildShareUrl(item.route, item.sample()));
    const url = share.origin + localize(share.pathname + share.search, locale);
    const blank = localize(item.path, locale);
    return html`<div class="calc-index__row">
        <span class="calc-index__icon"><${CaseIcon} kind=${item.route} /></span>
        <div class="calc-index__body">
            <h3 class="calc-index__title"><a class="calc-index__link" href=${url} onClick=${e => goUrl(e, url)}>${t(locale, item.titleKey)}<span class="visually-hidden">: ${t(locale, 'home.cardOpenSample')}</span></a></h3>
            <span class="muted calc-index__desc">${t(locale, item.descKey)}</span>
        </div>
        <a class="calc-index__blank" href=${blank} onClick=${e => go(e, blank)}>${t(locale, 'home.cardOpenBlank')}<span class="visually-hidden">: ${t(locale, item.titleKey)}</span></a>
    </div>`;
}

export function Landing({ settings }) {
    const locale = settings.locale;
    const go = (e, path) => followLink(e, path);
    const goUrl = (e, url) => {
        const u = new URL(url, window.location.origin);
        followLink(e, u.pathname + u.search);
    };
    // Design read: calm ledger language, ENERGY 1 / RHYTHM 1 / MOTION 1.
    // One focal point: a single navy masthead holding both the question and
    // the quick calculation that answers it.
    return html`<div>
        <section class="home-top">
            <div class="masthead__copy home-top__copy">
                <p class="smallcaps">${t(locale, 'home.eyebrow')}</p>
                <h1>${t(locale, 'home.title')}</h1>
                <p class="muted masthead__sub">${t(locale, 'home.subtitle')}</p>
                <div class="masthead__cta">
                    <a class="masthead__cta-link" href="#calculator-index">${t(locale, 'home.ctaBrowse')}</a>
                </div>
            </div>
            <div class="home-top__visual">
                <${HeroCalc} settings=${settings} />
            </div>
        </section>

        <section class="card calc-index" id="calculator-index" aria-label=${t(locale, 'home.calcsLabel')}>
            <h2 class="calc-index__heading">${t(locale, 'home.calcsLabel')}</h2>
            <p class="muted calc-index__hint">${t(locale, 'home.calcsHint')}</p>
            ${GROUPS.map(g => html`<div class="calc-index__group">
                <h3 class="smallcaps calc-index__group-label">${t(locale, g.labelKey)}</h3>
                ${g.items.map(it => calcRow(it, go, goUrl, locale))}
            </div>`)}
        </section>

        <${ConceptBand} settings=${settings} go=${go} />

        <section class="card" id="faq">
            <div class="trust-row">
                ${TRUST.map(([key, anchor]) => html`<a class="trust-badge" href=${anchor} onClick=${anchor === '#method' ? () => { const method = document.getElementById('method'); if (method) method.open = true; } : null}>✓ ${t(locale, key)}</a>`)}
            </div>
            <h2 class="faq-heading">${t(locale, 'home.faqTitle')}</h2>
            <div class="faq-list">
                ${FAQS.map(([id, q, a]) => html`<details class="faq" id=${id}>
                    <summary>${t(locale, q)}</summary>
                    <p class="muted" style="font-size:var(--fs-sm)">${t(locale, a)}</p>
                </details>`)}
            </div>
            <details class="method" id="method">
                <summary>${t(locale, 'method.title')}</summary>
                <p class="muted" style="font-size:var(--fs-sm); margin:8px 0 6px">${t(locale, 'method.xirr')}</p>
                <p class="muted" style="font-size:var(--fs-sm); margin:0 0 6px">${t(locale, 'method.adjClose')}</p>
                <p class="muted" style="font-size:var(--fs-sm); margin:0 0 6px">${t(locale, 'method.flat')}</p>
                <p class="muted" style="font-size:var(--fs-sm); margin:0 0 6px">${t(locale, 'method.wealth')}</p>
                <p class="muted" style="font-size:var(--fs-sm); margin:0 0 6px">${t(locale, 'method.retire')}</p>
                <p class="muted" style="font-size:var(--fs-sm); margin:0">${t(locale, 'method.disclaimer')}</p>
            </details>
        </section>
    </div>`;
}
