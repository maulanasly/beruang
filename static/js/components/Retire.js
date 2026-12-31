import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { retireComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, errorMessage, formatFixed, formatPercentShort } from '../utils.js';
import { fieldError } from '../validate.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { RetireChart } from './RetireChart.js';
import { ResultStatus } from './ResultStatus.js';
import { InfoTip } from './InfoTip.js';

const LABELS = {
    years_to_retire: 'retire.yearsToRetire',
    monthly_need_today: 'retire.monthlyNeed',
    other_income_monthly_today: 'retire.otherIncome',
    current_savings: 'retire.currentSavings',
    current_monthly_invest: 'retire.currentMonthly',
    contribution_growth_annual: 'retire.contributionGrowth',
    inflation_annual: 'retire.inflation',
    invest_return_annual: 'retire.investReturn',
    withdrawal_rate: 'retire.withdrawalRate',
};
const GROUPS = [
    ['retire.groupNeed', ['years_to_retire', 'monthly_need_today', 'other_income_monthly_today']],
    ['retire.groupSaving', ['current_savings', 'current_monthly_invest', 'contribution_growth_annual']],
    ['retire.groupAssumptions', ['inflation_annual', 'invest_return_annual', 'withdrawal_rate']],
];
const FIELDS = Object.keys(LABELS);

// Percent on screen, fractions on the wire (same convention as rent-buy).
const RATE_FIELDS = ['inflation_annual', 'invest_return_annual', 'withdrawal_rate', 'contribution_growth_annual'];

// Mirrors src/calc/retire.rs bounds (rates on screen are percent). Optional
// fields count as 0 when blank.
const RULES = [
    { key: 'years_to_retire', label: 'retire.yearsToRetire', min: 1, max: 50, int: true },
    { key: 'monthly_need_today', label: 'retire.monthlyNeed', min: 0, gt: true },
    { key: 'inflation_annual', label: 'retire.inflation', min: 0, max: 100 },
    { key: 'invest_return_annual', label: 'retire.investReturn', min: 0, max: 100 },
    { key: 'current_savings', label: 'retire.currentSavings', min: 0, optional: true },
    { key: 'withdrawal_rate', label: 'retire.withdrawalRate', min: 0, gt: true, max: 100 },
    { key: 'current_monthly_invest', label: 'retire.currentMonthly', min: 0, optional: true },
    { key: 'contribution_growth_annual', label: 'retire.contributionGrowth', min: 0, max: 100, optional: true },
    { key: 'other_income_monthly_today', label: 'retire.otherIncome', min: 0, optional: true },
];

const DEFAULTS = {
    years_to_retire: 20, monthly_need_today: 10000000,
    inflation_annual: 4, invest_return_annual: 8,
    current_savings: 100000000, withdrawal_rate: 4,
    current_monthly_invest: 2000000,
    contribution_growth_annual: 0, other_income_monthly_today: 0,
};
// Same plan at US price levels.
const USD_AMOUNTS = { monthly_need_today: 4000, current_savings: 50000, current_monthly_invest: 500 };
const defaultsFor = (currency) => (currency === 'USD' ? { ...DEFAULTS, ...USD_AMOUNTS } : { ...DEFAULTS });

export function Retire({ settings }) {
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
        const inputs = { ...DEFAULTS, ...(inputsOverride || form) };
        // Show shared inputs even when they fail validation.
        if (inputsOverride) setForm({ ...inputs });
        const invalid = fieldError(inputs, RULES, locale);
        if (invalid) { setError(invalid); return; }
        setLoading(true); setError('');
        try {
            const payload = Object.fromEntries(
                FIELDS.map((key) => [
                    key,
                    RATE_FIELDS.includes(key) ? Number(inputs[key]) / 100 : Number(inputs[key]),
                ]),
            );
            const data = await retireComparison(payload);
            data.calculatedAt = new Date().toISOString();
            data.currentMonthly = payload.current_monthly_invest;
            data.raise = payload.contribution_growth_annual;
            data.rate = payload.invest_return_annual;
            data.withdrawal = payload.withdrawal_rate;
            setResult(data);
            setCalculatedInputs(JSON.stringify(inputs));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) { setError(errorMessage(e, locale)); }
        finally { setLoading(false); }
    }

    // Compares what is invested now with what is needed, so someone already
    // on track is told so.
    function verdict() {
        if (!result) return null;
        const vars = { current: cc(result.currentMonthly), required: cc(result.required_monthly), add: cc(result.additional_monthly) };
        const good = { tone: 'var(--success)' };
        if (result.target_fund <= 0) return { ...good, text: t(locale, 'retire.verdictCovered') };
        if (result.required_monthly <= 0) return { ...good, text: t(locale, 'retire.verdictFunded') };
        if (result.on_track) return { ...good, text: t(locale, 'retire.verdictOnTrack'), sub: t(locale, 'retire.verdictOnTrackSub', vars) };
        const start = result.currentMonthly <= 0;
        return {
            tone: 'var(--chart-orange)',
            text: t(locale, start ? 'retire.verdictStart' : 'retire.verdictAdd', vars),
            sub: start ? null : t(locale, 'retire.verdictAddSub', vars),
        };
    }

    // Capped at 60 years by the backend (null).
    function lastsText(months) {
        if (months == null) return t(locale, 'retire.lastsLong');
        if (months < 12) return t(locale, 'retire.lastsMonths', { months });
        return t(locale, 'retire.lastsYears', { years: Math.floor(months / 12) });
    }

    // Under 30 years is short for someone retiring in their fifties.
    const isShort = (months) => months != null && months < 360;

    function field(key) {
        const id = `rt-${key}`;
        // for/id: the InfoTip button inside would otherwise take the label.
        return html`<label for=${id}>
            <span>${t(locale, LABELS[key])}${key === 'withdrawal_rate' ? html` <${InfoTip} locale=${locale} tipKey="glossary.withdrawalRate" />` : ''}</span>
            ${RATE_FIELDS.includes(key)
                ? html`<input id=${id} type="number" min="0" max="100" step="any" value=${form[key]} onInput=${e => set(key, e.target.value)} />`
                : html`<${AmountInput} id=${id} locale=${locale} value=${form[key]} onInput=${e => set(key, e.target.value)} />`}
        </label>`;
    }

    // Current pace next to the pace that reaches the target.
    function planTable() {
        const last = result.schedule[result.schedule.length - 1];
        const deflate = result.target_fund > 0 ? result.target_fund_today / result.target_fund : null;
        const cell = (v) => html`<td class="num" title=${full(v)}>${cc(v)}</td>`;
        const lasts = (m) => html`<td class="num" style=${isShort(m) ? 'color:var(--chart-orange)' : null}>${lastsText(m)}</td>`;
        return html`<div class="rb-compare"><div class="ledger-table-wrap"><table>
            <thead><tr>
                <th scope="col"><span class="visually-hidden">${t(locale, 'rentbuy.tableItem')}</span></th>
                <th scope="col" class="num">${t(locale, 'retire.colCurrent')}</th>
                <th scope="col" class="num">${t(locale, 'retire.colRequired')}</th>
            </tr></thead>
            <tbody>
                <tr><th scope="row">${t(locale, result.raise > 0 ? 'retire.rowMonthlyFirst' : 'retire.rowMonthly')}</th>${cell(result.currentMonthly)}${cell(result.required_monthly)}</tr>
                <tr><th scope="row">${t(locale, 'retire.rowFund')}</th>${cell(result.projected_fund)}${cell(last.fund_value)}</tr>
                ${deflate != null && html`<tr><th scope="row">${t(locale, 'retire.rowFundToday')}</th>${cell(result.projected_fund * deflate)}${cell(last.fund_value * deflate)}</tr>`}
                ${deflate != null && html`<tr class="rb-compare__total"><th scope="row">${t(locale, 'retire.rowLasts')}</th>${lasts(result.current_lasts_months)}${lasts(result.required_lasts_months)}</tr>`}
            </tbody>
        </table></div>
            ${deflate != null && html`<p class="muted card-note">${t(locale, 'retire.lastsNote', { rate: formatPercentShort(result.rate, locale) })}</p>`}
        </div>`;
    }

    // The withdrawal rate alone decides the target, so a rate that empties
    // the fund early has to be called out even when the plan is "on track".
    function shortWarning() {
        const months = result.on_track ? result.current_lasts_months : result.required_lasts_months;
        if (!isShort(months)) return null;
        return t(locale, 'retire.lastsShort', { lasts: lastsText(months), rate: formatPercentShort(result.withdrawal, locale) });
    }

    const stale = !!result && calculatedInputs !== JSON.stringify(form);

    const cc = (value) => formatCompactCurrency(value, locale, currency);
    const full = (value) => formatCurrency(value, locale, currency);
    const v = verdict();
    // Rounded down: 99.9% is not there yet.
    const pct = result ? Math.floor(result.funded_ratio * 100 + 1e-7) : 0;
    const warning = result ? shortWarning() : null;
    const baseRate = result ? Math.round(result.rate * 10000) / 10000 : null;

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.retire" />
        <div class="page-head"><h1>${t(locale, 'nav.retire')}</h1><p class="muted">${t(locale, 'retire.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale, 'howto.retire1'), t(locale, 'howto.retire2'), t(locale, 'howto.retire3')]} />
        <div class="card">
            ${GROUPS.map(([titleKey, keys]) => html`<div style="margin-top:12px">
                <div class="smallcaps">${t(locale, titleKey)}</div>
                <div class="entry-grid" style="--cols:3; margin-top:8px">${keys.map(field)}</div>
            </div>`)}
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
                ${v.sub && html`<div style="font-size:var(--fs-sm); margin-top:4px">${v.sub}</div>`}
                ${warning && html`<div style="font-size:var(--fs-sm); margin-top:4px">${warning}</div>`}
            </div>`}
            <div class="summary-cards">
                <div class="card"><div class="smallcaps">${t(locale, 'retire.needAtRetirement')}</div><div class="amount" title=${full(result.need_at_retirement_monthly)} style="font-size:var(--fs-md)">${cc(result.need_at_retirement_monthly)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'retire.targetFund')}</div><div class="amount" title=${full(result.target_fund)} style="font-size:var(--fs-md)">${cc(result.target_fund)}</div><div class="muted" style="font-size:var(--fs-sm)">${t(locale, 'retire.worthToday', { amount: cc(result.target_fund_today) })}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'retire.onTrack')}</div><div class="amount" style="font-size:var(--fs-md); color:${result.on_track ? 'var(--success)' : 'var(--chart-orange)'}">${formatFixed(pct, locale, 0)}%</div>
                    <div style="height:8px; border-radius:999px; background:var(--chart-track); overflow:hidden; margin-top:6px"><div style="height:100%; width:${Math.min(pct, 100)}%; background:${result.on_track ? 'var(--success)' : 'var(--chart-orange)'}"></div></div></div>
            </div>
            <${RetireChart} schedule=${result.schedule} settings=${settings} />
            ${planTable()}
            ${result.target_fund > 0 && html`<div class="card">
                <h3 class="smallcaps card-title">${t(locale, 'retire.sensTitle')}</h3>
                <p class="muted card-note">${t(locale, 'retire.sensCaption')}</p>
                <ul class="rb-chips">
                    ${result.sensitivity.map((pt) => html`<li class=${pt.invest_return === baseRate ? 'current' : null} title=${full(pt.required_monthly)}>
                        <strong>${formatPercentShort(pt.invest_return, locale)}</strong>${pt.invest_return === baseRate ? html` <span class="muted">(${t(locale, 'rentbuy.sensYours')})</span>` : ''}: ${cc(pt.required_monthly)}${t(locale, 'retire.perMonth')}
                    </li>`)}
                </ul>
            </div>`}
        </div>`}
        <${RelatedCalcs} current="retire" settings=${settings} />
    </div>`;
}
