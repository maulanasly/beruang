import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { bondComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, formatPercent, errorMessage, formatFixed } from '../utils.js';
import { fieldError } from '../validate.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { BondChart } from './BondChart.js';
import { ResultStatus } from './ResultStatus.js';

const FIELDS = [
    ['nominal', 'bonds.nominal'],
    ['coupon_annual', 'bonds.coupon'],
    ['tenor_months', 'bonds.tenor'],
    ['price_pct', 'bonds.price'],
    ['tax_rate', 'bonds.tax'],
];

// Percent on screen, fractions on the wire (same convention as flat-loan).
const RATE_FIELDS = ['coupon_annual', 'tax_rate'];
// Screen-side caps mirroring the backend bounds (coupon 0-30, tax 0-100).
const RATE_MAX = { coupon_annual: '30', tax_rate: '100' };

// Mirrors src/calc/bonds.rs bounds (coupon and tax on screen are percent).
// Retail SBN start at Rp 1 million; other currencies only need an amount.
const rulesFor = (currency) => [
    { key: 'nominal', label: 'bonds.nominal', ...(currency === 'IDR' ? { min: 1000000 } : { min: 0, gt: true }) },
    { key: 'coupon_annual', label: 'bonds.coupon', min: 0, max: 30 },
    { key: 'tenor_months', label: 'bonds.tenor', min: 1, max: 360, int: true },
    { key: 'price_pct', label: 'bonds.price', min: 50, max: 150 },
    { key: 'tax_rate', label: 'bonds.tax', min: 0, max: 100 },
];

// Coupon and tenor follow ORI030T3 (July 2026).
const defaultsFor = (currency) => ({
    nominal: currency === 'USD' ? 1000 : 10000000, coupon_annual: 6.9,
    tenor_months: 36, price_pct: 100, tax_rate: 10,
});

export function Bonds({ settings }) {
    const locale = settings.locale;
    const currency = settings.currency;
    const [form, setForm] = useState(() => defaultsFor(currency));
    const lastCurrency = useRef(currency);
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [calculatedInputs, setCalculatedInputs] = useState(null);

    useEffect(() => {
        const shared = readSharedState();
        if (shared && shared.inputs) onCompare(shared.inputs);
    }, []);

    // Switching currency swaps the example amount, never an edited one.
    useEffect(() => {
        const prev = lastCurrency.current;
        if (prev === currency) return;
        lastCurrency.current = currency;
        setForm(cur => (JSON.stringify(cur) === JSON.stringify(defaultsFor(prev)) ? defaultsFor(currency) : cur));
    }, [currency]);

    function set(key, value) {
        setForm({ ...form, [key]: value });
    }

    async function onCompare(inputsOverride) {
        const inputs = { ...defaultsFor(currency), ...(inputsOverride || form) };
        // Show shared inputs even when they fail validation.
        if (inputsOverride) setForm({ ...inputs });
        const invalid = fieldError(inputs, rulesFor(currency), locale);
        if (invalid) { setError(invalid); return; }
        setLoading(true); setError('');
        try {
            const payload = Object.fromEntries(
                FIELDS.map(([key]) => [
                    key,
                    RATE_FIELDS.includes(key) ? Number(inputs[key]) / 100 : Number(inputs[key]),
                ]),
            );
            const data = await bondComparison(payload);
            data.calculatedAt = new Date().toISOString();
            setResult(data);
            setCalculatedInputs(JSON.stringify(inputs));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) { setError(errorMessage(e, locale)); }
        finally { setLoading(false); }
    }

    const cc = (value) => formatCompactCurrency(value, locale, currency);
    const full = (value) => formatCurrency(value, locale, currency);
    const stale = !!result && calculatedInputs !== JSON.stringify(form);
    const gain = result ? result.capital_gain : 0;
    // Negative net YTM (e.g. bought far above par) is a loss, not a green verdict.
    const ytmTone = result && result.ytm_net_nominal < 0 ? 'var(--danger)' : 'var(--success)';

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.bonds" />
        <div class="page-head"><h1>${t(locale, 'nav.bonds')}</h1><p class="muted">${t(locale, 'bonds.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale, 'howto.bond1'), t(locale, 'howto.bond2'), t(locale, 'howto.bond3')]} />
        <div class="card">
            <div class="entry-grid" style="--cols:3">
                ${FIELDS.map(([key, labelKey]) => html`<label>${t(locale, labelKey)}
                    ${RATE_FIELDS.includes(key)
                        ? html`<input type="number" min="0" max=${RATE_MAX[key]} step="any" value=${form[key]} onInput=${e => set(key, e.target.value)} />`
                        : html`<${AmountInput} locale=${locale} value=${form[key]} onInput=${e => set(key, e.target.value)} />`}
                </label>`)}
            </div>
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
                <button onClick=${() => onCompare()} disabled=${loading}>${loading ? t(locale, 'bonds.comparing') : t(locale, 'bonds.compare')}</button>
                <${ShareLink} route="bonds" state=${{ inputs: { ...form, rates_pct: 1 } }} locale=${locale} />
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
        </div>
        ${result && html`<div data-results class="results-anchor" aria-labelledby="results-heading">
            <h2 id="results-heading" class="results-heading" tabindex="-1">${t(locale, 'results.title')}</h2>
            <${ResultStatus} locale=${locale} stale=${stale} />
            <div class="card" style=${`border-left:4px solid ${ytmTone}`}>
                <div class="amount" style=${`font-size:var(--fs-lg); color:${ytmTone}`}>${t(locale, 'bonds.verdict', { monthly: full(result.monthly_coupon_net), ytm: formatFixed(result.ytm_net_nominal * 100, locale, 2) })}</div>
                <div style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'bonds.reinvested', { ytm: formatPercent(result.ytm_net_annual, locale) })}</div>
                <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'bonds.method')}</div>
            </div>
            <div class="summary-cards">
                <div class="card"><div class="smallcaps">${t(locale, 'bonds.couponNet')}</div><div class="amount" title=${full(result.monthly_coupon_net)}>${cc(result.monthly_coupon_net)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'bonds.totalCoupons')}</div><div class="amount" title=${full(result.total_coupon_net)} style="font-size:var(--fs-md)">${cc(result.total_coupon_net)}</div></div>
                ${Math.abs(gain) >= 0.5 && html`<div class="card"><div class="smallcaps">${t(locale, gain > 0 ? 'bonds.capitalGainUp' : 'bonds.capitalLoss')}</div><div class="amount" title=${full(Math.abs(gain) - result.discount_tax)} style="font-size:var(--fs-md); color:${gain > 0 ? 'var(--success)' : 'var(--danger)'}">${gain > 0 ? '▲ ' : '▼ '}${cc(Math.abs(gain) - result.discount_tax)}</div>
                    ${result.discount_tax > 0 && html`<div class="muted" style="font-size:var(--fs-xs)">${t(locale, 'bonds.discountTax', { amount: cc(result.discount_tax) })}</div>`}</div>`}
                <div class="card"><div class="smallcaps">${t(locale, 'bonds.ytmNet')}</div><div class="amount" style="font-size:var(--fs-md)">${formatPercent(result.ytm_net_nominal, locale)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'bonds.ytmGross')}</div><div class="amount" style="font-size:var(--fs-md)">${formatPercent(result.ytm_gross_nominal, locale)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'bonds.totalReceived')}</div><div class="amount" title=${full(result.total_net_received)} style="font-size:var(--fs-md)">${cc(result.total_net_received)}</div></div>
            </div>
            <${BondChart} schedule=${result.schedule} totalReceived=${result.total_net_received} settings=${settings} />
        </div>`}
        <${RelatedCalcs} current="bonds" settings=${settings} />
    </div>`;
}
