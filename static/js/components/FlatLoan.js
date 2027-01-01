import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { flatLoanComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, errorMessage } from '../utils.js';
import { fieldError } from '../validate.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { FlatLoanChart } from './FlatLoanChart.js';
import { ResultStatus } from './ResultStatus.js';

const KEYS = ['price', 'down_payment', 'flat_rate_annual', 'monthly_installment', 'tenor_months', 'upfront_fees'];
const LABELS = {
    price: 'flatloan.price', down_payment: 'flatloan.downPayment', flat_rate_annual: 'flatloan.flatRate',
    monthly_installment: 'flatloan.installment', tenor_months: 'flatloan.tenorMonths', upfront_fees: 'flatloan.upfrontFees',
};
// Dealers quote either the flat rate or just the installment.
const MODES = [['rate', 'flatloan.modeRate'], ['installment', 'flatloan.modeInstallment']];
const fieldsFor = (mode) => KEYS.filter(k => k !== (mode === 'installment' ? 'flat_rate_annual' : 'monthly_installment'));

// Mirrors src/calc/flatloan.rs bounds (rate on screen is percent).
const LIMITS = {
    price: { min: 0, gt: true }, down_payment: { min: 0 }, flat_rate_annual: { min: 0, max: 100 },
    monthly_installment: { min: 0, gt: true }, tenor_months: { min: 1, max: 360, int: true }, upfront_fees: { min: 0 },
};

const DEFAULTS = {
    price: 150000000, down_payment: 30000000, quote: 'rate',
    flat_rate_annual: 5, monthly_installment: 3830000, tenor_months: 36, upfront_fees: 1500000, first_payment_upfront: 0,
};
const defaultsFor = (currency) => currency === 'USD'
    ? { ...DEFAULTS, price: 30000, down_payment: 6000, monthly_installment: 766, upfront_fees: 500 } : { ...DEFAULTS };

export function FlatLoan({ settings }) {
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

    // Switching currency swaps the example amounts, never edited ones.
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
        // Show shared inputs even when they fail validation, so the error
        // refers to values the user can see.
        if (inputsOverride) setForm({ ...inputs });
        const byInstallment = inputs.quote === 'installment';
        const upfront = Number(inputs.first_payment_upfront) === 1;
        const fields = fieldsFor(inputs.quote);
        const rules = fields.map(key => ({ key, label: LABELS[key], ...LIMITS[key], ...(key === 'tenor_months' && upfront ? { min: 2 } : {}) }));
        const loan = Number(inputs.price) - Number(inputs.down_payment);
        const invalid = fieldError(inputs, rules, locale)
            || (loan <= 0 ? t(locale, 'validate.dpBelowPrice') : '')
            || (byInstallment && Number(inputs.monthly_installment) * Number(inputs.tenor_months) < loan - Number(inputs.tenor_months)
                ? t(locale, 'flatloan.installmentLow', { loan: formatCurrency(loan, locale, currency) }) : '');
        if (invalid) { setError(invalid); if (inputsOverride) setResult(null); return; }
        setLoading(true); setError('');
        try {
            const payload = Object.fromEntries(fields.map(key => [key, key === 'flat_rate_annual' ? Number(inputs[key]) / 100 : Number(inputs[key])]));
            payload.first_payment_upfront = upfront;
            const data = await flatLoanComparison(payload);
            data.calculatedAt = new Date().toISOString();
            data.upfront = upfront;
            setResult(data);
            setCalculatedInputs(JSON.stringify(inputs));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) { setError(errorMessage(e, locale)); }
        finally { setLoading(false); }
    }

    const cc = (value) => formatCompactCurrency(value, locale, currency);
    const full = (value) => formatCurrency(value, locale, currency);
    const stale = !!result && calculatedInputs !== JSON.stringify(form);
    const pct = (fraction) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(fraction * 100)}%`;
    const rate = result ? result.true_annual_nominal : null;
    // Red only when the quote hides a higher rate; a real 0% is no warning.
    const hides = result && (rate == null || rate - result.flat_rate_annual > 0.0005);

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.flatLoan" />
        <div class="page-head"><h1>${t(locale, 'nav.flatLoan')}</h1><p class="muted">${t(locale, 'flatloan.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale, 'howto.flat1'), t(locale, 'howto.flat2'), t(locale, 'howto.flat3')]} />
        <div class="card">
            <fieldset class="flat-choice">
                <legend>${t(locale, 'flatloan.quoteLabel')}</legend>
                ${MODES.map(([mode, label]) => html`<label><input type="radio" name="flat-quote" checked=${form.quote === mode} onChange=${() => set('quote', mode)} /> ${t(locale, label)}</label>`)}
            </fieldset>
            <div class="entry-grid flat-grid">
                ${fieldsFor(form.quote).map(key => html`<label key=${key}>${t(locale, LABELS[key])}
                    ${key === 'flat_rate_annual'
                        ? html`<input type="number" min="0" max="100" step="any" value=${form[key]} onInput=${e => set(key, e.target.value)} />`
                        : html`<${AmountInput} locale=${locale} value=${form[key]} onInput=${e => set(key, e.target.value)} />`}
                </label>`)}
                <label key="first">${t(locale, 'flatloan.firstPayment')}
                    <select value=${String(Number(form.first_payment_upfront))} onChange=${e => set('first_payment_upfront', Number(e.target.value))}>
                        <option value="0">${t(locale, 'flatloan.firstLater')}</option>
                        <option value="1">${t(locale, 'flatloan.firstUpfront')}</option>
                    </select>
                </label>
            </div>
            <p class="muted card-note">${t(locale, 'flatloan.feesNote')}</p>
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
            <div class="card" style=${`border-left:4px solid ${hides ? 'var(--danger)' : 'var(--hairline-strong)'}`}>
                <div class="amount" style=${`font-size:var(--fs-lg); color:${hides ? 'var(--danger)' : 'var(--ink)'}`}>${rate == null ? t(locale, 'flatloan.verdictNone') : t(locale, 'flatloan.verdict', { rate: pct(rate) })}</div>
                <p style="margin:6px 0 0">${t(locale, 'flatloan.compareLine', { flat: pct(result.flat_rate_annual), eff: pct(result.effective_annual_nominal) })}${result.upfront_fees > 0 && rate != null ? ` ${t(locale, 'flatloan.feesLine', { rate: pct(rate) })}` : ''}</p>
                <p class="muted" style="font-size:var(--fs-sm); margin:4px 0 0">${t(locale, 'flatloan.method')}</p>
            </div>
            <div class="summary-cards">
                ${[
                    ['flatloan.installment', result.monthly_installment, t(locale, 'flatloan.times', { n: result.schedule.length + (result.upfront ? 1 : 0) })],
                    ['flatloan.dueAtSigning', result.due_at_signing, t(locale, result.upfront ? 'flatloan.dueWithFirst' : 'flatloan.dueParts')],
                    ['flatloan.extraCost', result.total_interest + result.upfront_fees, t(locale, 'flatloan.extraParts', { interest: cc(result.total_interest), fees: cc(result.upfront_fees) })],
                    ['flatloan.totalAll', result.total_with_down_payment, t(locale, 'flatloan.totalParts')],
                ].map(([label, value, note]) => html`<div class="card"><div class="smallcaps">${t(locale, label)}</div><div class="amount" title=${full(value)}>${cc(value)}</div><div class="muted" style="font-size:var(--fs-sm)">${note}</div></div>`)}
            </div>
            <${FlatLoanChart} schedule=${result.schedule} settings=${settings} />
        </div>`}
        <${RelatedCalcs} current="flat-loan" settings=${settings} />
    </div>`;
}
