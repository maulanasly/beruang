import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { retireComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, errorMessage, formatFixed } from '../utils.js';
import { fieldError } from '../validate.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { RetireChart } from './RetireChart.js';
import { ResultStatus } from './ResultStatus.js';

const FIELDS = [
    ['years_to_retire', 'retire.yearsToRetire'],
    ['monthly_need_today', 'retire.monthlyNeed'],
    ['inflation_annual', 'retire.inflation'],
    ['invest_return_annual', 'retire.investReturn'],
    ['current_savings', 'retire.currentSavings'],
    ['withdrawal_rate', 'retire.withdrawalRate'],
    ['current_monthly_invest', 'retire.currentMonthly'],
];

// Percent on screen, fractions on the wire (same convention as rent-buy).
const RATE_FIELDS = ['inflation_annual', 'invest_return_annual', 'withdrawal_rate'];

// Mirrors src/calc/retire.rs bounds (rates on screen are percent).
const RULES = [
    { key: 'years_to_retire', label: 'retire.yearsToRetire', min: 1, max: 50, int: true },
    { key: 'monthly_need_today', label: 'retire.monthlyNeed', min: 0, gt: true },
    { key: 'inflation_annual', label: 'retire.inflation', min: 0, max: 100 },
    { key: 'invest_return_annual', label: 'retire.investReturn', min: 0, max: 100 },
    { key: 'current_savings', label: 'retire.currentSavings', min: 0 },
    { key: 'withdrawal_rate', label: 'retire.withdrawalRate', min: 0, gt: true, max: 100 },
    { key: 'current_monthly_invest', label: 'retire.currentMonthly', min: 0 },
];

const DEFAULTS = {
    years_to_retire: 20, monthly_need_today: 10000000,
    inflation_annual: 4, invest_return_annual: 8,
    current_savings: 100000000, withdrawal_rate: 4,
    current_monthly_invest: 2000000,
};

export function Retire({ settings }) {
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
        // Show shared inputs even when they fail validation.
        if (inputsOverride) setForm({ ...inputs });
        const invalid = fieldError(inputs, RULES, locale);
        if (invalid) { setError(invalid); return; }
        setLoading(true); setError('');
        try {
            const payload = Object.fromEntries(
                FIELDS.map(([key]) => [
                    key,
                    RATE_FIELDS.includes(key) ? Number(inputs[key]) / 100 : Number(inputs[key]),
                ]),
            );
            const data = await retireComparison(payload);
            data.calculatedAt = new Date().toISOString();
            setResult(data);
            setCalculatedInputs(JSON.stringify(inputs));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) { setError(errorMessage(e, locale)); }
        finally { setLoading(false); }
    }

    function verdict() {
        if (!result) return null;
        if (result.required_monthly <= 0) {
            return { tone: 'var(--success)', text: t(locale, 'retire.verdictFunded'), sub: t(locale, 'retire.method') };
        }
        return {
            tone: 'var(--chart-orange)',
            text: t(locale, 'retire.verdictInvest', { amount: formatCompactCurrency(result.required_monthly, locale, currency) }),
            sub: result.shortfall > 0
                ? t(locale, 'retire.verdictGap', { amount: formatCompactCurrency(result.shortfall, locale, currency) })
                : t(locale, 'retire.method'),
        };
    }

    const stale = !!result && calculatedInputs !== JSON.stringify(form);

    const cc = (value) => formatCompactCurrency(value, locale, currency);
    const full = (value) => formatCurrency(value, locale, currency);
    const v = verdict();
    const ratio = result ? Math.min(result.funded_ratio, 1) : 0;

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.retire" />
        <div class="page-head"><h1>${t(locale, 'nav.retire')}</h1><p class="muted">${t(locale, 'retire.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale, 'howto.retire1'), t(locale, 'howto.retire2'), t(locale, 'howto.retire3')]} />
        <div class="card">
            <div class="entry-grid" style="--cols:3">
                ${FIELDS.map(([key, labelKey]) => html`<label>${t(locale, labelKey)}
                    ${RATE_FIELDS.includes(key)
                        ? html`<input type="number" min="0" max="100" step="any" value=${form[key]} onInput=${e => set(key, e.target.value)} />`
                        : html`<${AmountInput} locale=${locale} value=${form[key]} onInput=${e => set(key, e.target.value)} />`}
                </label>`)}
            </div>
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
                <button onClick=${() => onCompare()} disabled=${loading}>${loading ? t(locale, 'retire.comparing') : t(locale, 'retire.compare')}</button>
                <${ShareLink} route="retire" state=${{ inputs: { ...form, rates_pct: 1 } }} locale=${locale} />
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
        </div>
        ${result && html`<div data-results class="results-anchor" aria-labelledby="results-heading">
            <h2 id="results-heading" class="results-heading" tabindex="-1">${t(locale, 'results.title')}</h2>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${v && html`<div class="card" style=${`border-left:4px solid ${v.tone}`}>
                <div class="amount" style=${`font-size:var(--fs-lg); color:${v.tone}`}>${v.text}</div>
                <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${v.sub}</div>
            </div>`}
            <div class="summary-cards">
                <div class="card"><div class="smallcaps">${t(locale, 'retire.targetFund')}</div><div class="amount" title=${full(result.target_fund)} style="font-size:var(--fs-md)">${cc(result.target_fund)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'retire.requiredMonthly')}</div><div class="amount" title=${full(result.required_monthly)} style="font-size:var(--fs-md)">${cc(result.required_monthly)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'retire.needAtRetirement')}</div><div class="amount" title=${full(result.need_at_retirement_monthly)} style="font-size:var(--fs-md)">${cc(result.need_at_retirement_monthly)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'retire.onTrack')}</div><div class="amount" style="font-size:var(--fs-md); color:${result.funded_ratio >= 1 ? 'var(--success)' : 'var(--chart-orange)'}">${formatFixed(result.funded_ratio * 100, locale, 0)}%</div></div>
            </div>
            <${RetireChart} schedule=${result.schedule} targetFund=${result.target_fund} settings=${settings} />
            <div class="card">
                <div class="smallcaps">${t(locale, 'retire.sensTitle')}</div>
                <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'retire.sensCaption')}</div>
                <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:8px">
                    ${result.sensitivity.map((pt) => html`<span style="display:inline-block; padding:2px 10px; border-radius:999px; font-size:var(--fs-sm); background:var(--chart-track); white-space:nowrap" title=${full(pt.required_monthly)}>
                        ${formatFixed(pt.invest_return * 100, locale, 0)}%: ${cc(pt.required_monthly)}${t(locale, 'retire.perMonth')}
                    </span>`)}
                </div>
            </div>
            <div class="card">
                <div style="display:flex; justify-content:space-between; font-size:var(--fs-sm)"><span>${t(locale, 'retire.onTrack')}</span><span class="num">${formatFixed(ratio * 100, locale, 0)}%</span></div>
                <div style="height:10px; border-radius:999px; background:var(--chart-track); overflow:hidden; margin-top:4px"><div style="height:100%; width:${(ratio * 100).toFixed(1)}%; background:${result.funded_ratio >= 1 ? 'var(--success)' : 'var(--chart-blue)'}"></div></div>
            </div>
        </div>`}
        <${RelatedCalcs} current="retire" settings=${settings} />
    </div>`;
}
