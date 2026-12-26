import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { flatLoanComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, formatPercent, errorMessage, formatFixed } from '../utils.js';
import { fieldError } from '../validate.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { FlatLoanChart } from './FlatLoanChart.js';
import { ResultStatus } from './ResultStatus.js';

const FIELDS = [
    ['price', 'flatloan.price'],
    ['down_payment', 'flatloan.downPayment'],
    ['flat_rate_annual', 'flatloan.flatRate'],
    ['tenor_months', 'flatloan.tenorMonths'],
    ['upfront_fees', 'flatloan.upfrontFees'],
];

// Percent on screen, fractions on the wire (same convention as rent-buy).
const RATE_FIELDS = ['flat_rate_annual'];

// Mirrors src/calc/flatloan.rs bounds (rate on screen is percent).
const RULES = [
    { key: 'price', label: 'flatloan.price', min: 0, gt: true },
    { key: 'down_payment', label: 'flatloan.downPayment', min: 0 },
    { key: 'flat_rate_annual', label: 'flatloan.flatRate', min: 0, max: 100 },
    { key: 'tenor_months', label: 'flatloan.tenorMonths', min: 1, max: 360, int: true },
    { key: 'upfront_fees', label: 'flatloan.upfrontFees', min: 0 },
];

const DEFAULTS = {
    price: 150000000, down_payment: 30000000,
    flat_rate_annual: 5, tenor_months: 35, upfront_fees: 1500000,
};

export function FlatLoan({ settings }) {
    const locale = settings.locale;
    const currency = settings.currency;
    const [form, setForm] = useState({ ...DEFAULTS });
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [calculatedInputs, setCalculatedInputs] = useState(null);

    useEffect(() => {
        const shared = readSharedState();
        if (shared && shared.inputs) onCompare(shared.inputs);
    }, []);

    function set(key, value) {
        setForm({ ...form, [key]: value });
    }

    async function onCompare(inputsOverride) {
        const inputs = { ...DEFAULTS, ...(inputsOverride || form) };
        // Show shared inputs even when they fail validation, so the error
        // refers to values the user can see.
        if (inputsOverride) setForm({ ...inputs });
        const invalid = fieldError(inputs, RULES, locale)
            || (Number(inputs.down_payment) >= Number(inputs.price) ? t(locale, 'validate.dpBelowPrice') : '');
        if (invalid) { setError(invalid); return; }
        setLoading(true); setError('');
        try {
            const payload = Object.fromEntries(
                FIELDS.map(([key]) => [
                    key,
                    RATE_FIELDS.includes(key) ? Number(inputs[key]) / 100 : Number(inputs[key]),
                ]),
            );
            const data = await flatLoanComparison(payload);
            data.calculatedAt = new Date().toISOString();
            data.flatPct = Number(inputs.flat_rate_annual);
            setResult(data);
            setCalculatedInputs(JSON.stringify(inputs));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) { setError(errorMessage(e, locale)); }
        finally { setLoading(false); }
    }

    const cc = (value) => formatCompactCurrency(value, locale, currency);
    const full = (value) => formatCurrency(value, locale, currency);
    const stale = !!result && calculatedInputs !== JSON.stringify(form);
    // Red only when the flat quote hides a higher true rate; a 0% promo
    // (flat = effective) is not a warning.
    const flatTone = result && result.effective_annual_nominal * 100 - result.flatPct > 0.05 ? 'var(--danger)' : 'var(--ink)';

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.flatLoan" />
        <div class="page-head"><h1>${t(locale, 'nav.flatLoan')}</h1><p class="muted">${t(locale, 'flatloan.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale, 'howto.flat1'), t(locale, 'howto.flat2'), t(locale, 'howto.flat3')]} />
        <div class="card">
            <div class="entry-grid" style="--cols:3">
                ${FIELDS.map(([key, labelKey]) => html`<label>${t(locale, labelKey)}
                    ${RATE_FIELDS.includes(key)
                        ? html`<input type="number" min="0" max="100" step="any" value=${form[key]} onInput=${e => set(key, e.target.value)} />`
                        : html`<${AmountInput} locale=${locale} value=${form[key]} onInput=${e => set(key, e.target.value)} />`}
                </label>`)}
            </div>
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
                <button onClick=${() => onCompare()} disabled=${loading}>${loading ? t(locale, 'flatloan.comparing') : t(locale, 'flatloan.compare')}</button>
                <${ShareLink} route="flat-loan" state=${{ inputs: { ...form, rates_pct: 1 } }} locale=${locale} />
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
        </div>
        ${result && html`<div data-results class="results-anchor" aria-labelledby="results-heading">
            <h2 id="results-heading" class="results-heading" tabindex="-1">${t(locale, 'results.title')}</h2>
            <${ResultStatus} locale=${locale} stale=${stale} />
            <div class="card" style=${`border-left:4px solid ${flatTone === 'var(--ink)' ? 'var(--hairline-strong)' : flatTone}`}>
                <div class="amount" style=${`font-size:var(--fs-lg); color:${flatTone}`}>${t(locale, 'flatloan.verdict', { flat: formatFixed(result.flatPct, locale, 1), eff: formatFixed(result.effective_annual_nominal * 100, locale, 1) })}</div>
                <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'flatloan.method')}</div>
            </div>
            <div class="summary-cards">
                <div class="card"><div class="smallcaps">${t(locale, 'flatloan.installment')}</div><div class="amount" title=${full(result.monthly_installment)}>${cc(result.monthly_installment)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'flatloan.totalInterest')}</div><div class="amount" title=${full(result.total_interest)}>${cc(result.total_interest)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'flatloan.totalPayable')}</div><div class="amount" title=${full(result.total_payable)}>${cc(result.total_payable)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'flatloan.nominalAnnual')}</div><div class="amount" style="font-size:var(--fs-md)">${formatPercent(result.effective_annual_nominal, locale)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'flatloan.aprAnnual')}</div><div class="amount" style="font-size:var(--fs-md)">${formatPercent(result.effective_annual_rate, locale)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'flatloan.multiple')}</div><div class="amount" style="font-size:var(--fs-md)">${formatFixed(result.true_cost_multiple, locale, 3)}×</div></div>
            </div>
            <${FlatLoanChart} schedule=${result.schedule} totalPayable=${result.total_payable} settings=${settings} />
        </div>`}
        <${RelatedCalcs} current="flat-loan" settings=${settings} />
    </div>`;
}
