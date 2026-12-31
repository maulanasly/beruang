import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { rentBuyComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, yearLabel, errorMessage, formatFixed, formatPercentShort } from '../utils.js';
import { fieldError } from '../validate.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { ResultStatus } from './ResultStatus.js';
import { InfoTip } from './InfoTip.js';
import { RentBuyChart } from './RentBuyChart.js';
import { NetWorthChart } from './NetWorthChart.js';

// Rate fields are entered as percent (7 = 7%) and converted to fractions
// for the wire. Legacy share links (fractions, no marker) are migrated.
const RATE_FIELDS = [
    'mortgage_rate_annual', 'floating_rate_annual',
    'home_appreciation_annual', 'rent_growth_annual', 'other_growth_annual',
    'invest_return_annual', 'selling_cost_rate',
];

// API payload keys sent as plain numbers; the closing-cost estimate and the
// fixed/floating pair are added in onCompare. Wealth-layer defaults match the backend, so
// payloads and share links saved before they existed keep working.
const API_FIELDS = [
    'house_price', 'down_payment', 'mortgage_rate_annual', 'tenor_years',
    'rent_per_month', 'other_buy_costs_per_month',
    'home_appreciation_annual', 'rent_growth_annual', 'other_growth_annual',
    'invest_return_annual', 'closing_costs', 'selling_cost_rate',
    'wait_years', 'gross_monthly_income',
];

const LABELS = {
    house_price: 'rentbuy.housePrice',
    down_payment: 'rentbuy.downPayment',
    mortgage_rate_annual: 'rentbuy.mortgageRate',
    tenor_years: 'rentbuy.tenorYears',
    fixed_years: 'rentbuy.fixedYears',
    floating_rate_annual: 'rentbuy.floatingRate',
    rent_per_month: 'rentbuy.rentPerMonth',
    other_buy_costs_per_month: 'rentbuy.otherBuyCosts',
    home_appreciation_annual: 'rentbuy.appreciation',
    rent_growth_annual: 'rentbuy.rentGrowth',
    other_growth_annual: 'rentbuy.otherGrowth',
    invest_return_annual: 'rentbuy.investReturn',
    closing_costs: 'rentbuy.closingCosts',
    selling_cost_rate: 'rentbuy.sellingRate',
    wait_years: 'rentbuy.waitYears',
    gross_monthly_income: 'rentbuy.income',
};

// Input groups, each a similar category. Down payment renders custom
// (amount/percent toggle) wherever its group maps it.
const GROUP_FINANCING = ['house_price', 'down_payment', 'closing_costs', 'selling_cost_rate', 'tenor_years', 'mortgage_rate_annual', 'fixed_years', 'floating_rate_annual'];
const GROUP_MONTHLY = ['rent_per_month', 'other_buy_costs_per_month', 'rent_growth_annual', 'other_growth_annual'];
const GROUP_MARKET = ['home_appreciation_annual', 'invest_return_annual', 'wait_years', 'gross_monthly_income'];

// Blank closing_costs = estimate; blank fixed_years = one rate until paid
// off. The rates follow published December 2026 offers: about 5% fixed for
// 3 years, then BCA's 11% floating (other banks are nearer 13%).
const FORM_DEFAULTS = {
    house_price: 800000000, down_payment: 160000000,
    dp_mode: 'amount', dp_percent: 20,
    mortgage_rate_annual: 5, tenor_years: 20,
    fixed_years: 3, floating_rate_annual: 11,
    rent_per_month: 3000000, other_buy_costs_per_month: 500000,
    home_appreciation_annual: 4, rent_growth_annual: 3,
    other_growth_annual: 3, invest_return_annual: 8,
    closing_costs: '', selling_cost_rate: 5,
    wait_years: 0, gross_monthly_income: 0,
};

// Same scenario at US price levels, so a USD form doesn't open on an
// 800-million-dollar house. US mortgages are fixed until paid off.
const USD_AMOUNTS = {
    house_price: 400000, down_payment: 80000, rent_per_month: 1800, other_buy_costs_per_month: 400,
    mortgage_rate_annual: 7, fixed_years: '', floating_rate_annual: '',
};
const defaultsFor = (currency) => (currency === 'USD' ? { ...FORM_DEFAULTS, ...USD_AMOUNTS } : { ...FORM_DEFAULTS });

// Percent-mode presets. A custom value arriving via a share link is kept
// as an extra option so the round trip stays exact.
const DP_PRESETS = [20, 30, 40, 50, 70];

const BUY_COLOR = 'var(--chart-blue)';
const RENT_COLOR = 'var(--chart-orange)';

const isBlank = (v) => v === '' || v == null;
// The floating rate only matters when the fixed period ends before the loan.
const hasFloating = (f) => !isBlank(f.fixed_years) && !(Number(f.fixed_years) >= Number(f.tenor_years));

// Effective down-payment rupiah for either entry mode.
function dpEffective(f) {
    if (f.dp_mode === 'percent') {
        return Number(f.house_price) * Number(f.dp_percent) / 100;
    }
    return Number(f.down_payment);
}

// Shared-state restore: new links carry percent rates with a marker;
// legacy links carry fractions and get ×100 on the rate fields.
// Links from before the estimate and floating rate keep their old result:
// no closing costs unless given, one rate throughout.
function migrateShared(inputs) {
    const out = { ...FORM_DEFAULTS, closing_costs: 0, fixed_years: '', floating_rate_annual: '', ...inputs };
    if (inputs.rates_pct !== 1) {
        // Only keys the link actually carried are fractions; defaults that
        // filled the gaps are already percent (5 must not become 500).
        for (const key of RATE_FIELDS) {
            if (key in inputs && Number.isFinite(Number(inputs[key]))) out[key] = Number(inputs[key]) * 100;
        }
    }
    return out;
}

// Mirrors src/calc/rentbuy.rs bounds (rates on screen are percent).
const RULES = [
    { key: 'house_price', label: 'rentbuy.housePrice', min: 0, gt: true },
    { key: 'mortgage_rate_annual', label: 'rentbuy.mortgageRate', min: 0, max: 100 },
    { key: 'tenor_years', label: 'rentbuy.tenorYears', min: 1, max: 30, int: true },
    { key: 'fixed_years', label: 'rentbuy.fixedYears', min: 1, max: 30, int: true, optional: true },
    { key: 'rent_per_month', label: 'rentbuy.rentPerMonth', min: 0 },
    { key: 'other_buy_costs_per_month', label: 'rentbuy.otherBuyCosts', min: 0 },
    { key: 'home_appreciation_annual', label: 'rentbuy.appreciation', min: 0, max: 100 },
    { key: 'rent_growth_annual', label: 'rentbuy.rentGrowth', min: 0, max: 100 },
    { key: 'other_growth_annual', label: 'rentbuy.otherGrowth', min: 0, max: 100 },
    { key: 'invest_return_annual', label: 'rentbuy.investReturn', min: 0, max: 100 },
    { key: 'closing_costs', label: 'rentbuy.closingCosts', min: 0, optional: true },
    { key: 'selling_cost_rate', label: 'rentbuy.sellingRate', min: 0, max: 100 },
    { key: 'wait_years', label: 'rentbuy.waitYears', min: 0, max: 10, int: true },
    { key: 'gross_monthly_income', label: 'rentbuy.income', min: 0, optional: true },
];

function rentBuyError(inputs, locale) {
    const base = fieldError(inputs, RULES, locale);
    if (base) return base;
    if (hasFloating(inputs)) {
        const bad = fieldError(inputs, [{ key: 'floating_rate_annual', label: 'rentbuy.floatingRate', min: 0, max: 100 }], locale);
        if (bad) return bad;
    }
    const dpBad = inputs.dp_mode === 'percent'
        ? fieldError(inputs, [{ key: 'dp_percent', label: 'rentbuy.downPayment', min: 0, max: 100 }], locale)
        : fieldError(inputs, [{ key: 'down_payment', label: 'rentbuy.downPayment', min: 0 }], locale);
    if (dpBad) return dpBad;
    if (dpEffective(inputs) > Number(inputs.house_price)) return t(locale, 'validate.dpAbovePrice');
    if (Number(inputs.wait_years) >= Number(inputs.tenor_years)) return t(locale, 'validate.waitBelowTenor');
    return '';
}

export function RentVsBuy({ settings }) {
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

    // Switching modes preserves the effective rupiah value, so nothing
    // is lost when the user flips between amount and percent.
    function setDpMode(mode) {
        if (mode === form.dp_mode) return;
        if (mode === 'percent') {
            const price = Number(form.house_price);
            const pct = price > 0 ? (Number(form.down_payment) / price) * 100 : FORM_DEFAULTS.dp_percent;
            setForm({ ...form, dp_mode: mode, dp_percent: Math.round(pct * 100) / 100 });
        } else {
            setForm({ ...form, dp_mode: mode, down_payment: Math.round(dpEffective(form)) });
        }
    }

    async function onCompare(inputsOverride) {
        // Old share links may lack newer keys; fall back to defaults
        // instead of sending NaN.
        const inputs = inputsOverride ? migrateShared(inputsOverride) : { ...form };
        // Show shared inputs even when they fail validation.
        if (inputsOverride) setForm({ ...inputs });
        const invalid = rentBuyError(inputs, locale);
        if (invalid) { setError(invalid); return; }
        setLoading(true); setError('');
        try {
            const payload = Object.fromEntries(
                API_FIELDS.map((key) => [
                    key,
                    key === 'down_payment'
                        ? dpEffective(inputs)
                        : RATE_FIELDS.includes(key) ? Number(inputs[key]) / 100 : Number(inputs[key]),
                ]),
            );
            const estimated = isBlank(inputs.closing_costs);
            if (estimated) payload.closing_cost_estimate = currency === 'USD' ? 'us' : 'id';
            const floating = hasFloating(inputs);
            if (floating) {
                payload.fixed_years = Number(inputs.fixed_years);
                payload.floating_rate_annual = Number(inputs.floating_rate_annual) / 100;
            }
            const data = await rentBuyComparison(payload);
            data.closingEstimated = estimated;
            data.calculatedAt = new Date().toISOString();
            data.waitYears = payload.wait_years;
            data.whyInputs = {
                g: payload.home_appreciation_annual,
                r: payload.mortgage_rate_annual,
                f: floating ? payload.floating_rate_annual : null,
                i: payload.invest_return_annual,
                loan: payload.house_price > payload.down_payment,
            };
            setResult(data);
            setCalculatedInputs(JSON.stringify(inputs));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) { setError(errorMessage(e, locale)); }
        finally { setLoading(false); }
    }

    // The winner is whoever has more wealth at the end of the tenor. The
    // crossover year is only set when the buyer stays ahead until then; a
    // lead that is later lost is reported as exactly that.
    // Colors name the side (same as the chart lines), not good or bad.
    function verdict() {
        if (!result) return null;
        const years = result.schedule.length - 1;
        const adv = result.net_advantage_buy_minus_rent;
        const from = result.net_worth_break_even_year;
        const amount = formatCompactCurrency(Math.abs(adv), locale, currency);
        if (from != null) {
            return {
                tone: BUY_COLOR,
                text: t(locale, 'rentbuy.verdictBuy', { amount, years }),
                sub: t(locale, 'rentbuy.leadLasting', { year: from }),
            };
        }
        const lead = result.temporary_buyer_lead;
        return {
            tone: RENT_COLOR,
            text: t(locale, 'rentbuy.verdictRent', { amount, years }),
            sub: !lead ? null : lead.from_year === lead.to_year
                ? t(locale, 'rentbuy.leadOneYear', { year: lead.from_year })
                : t(locale, 'rentbuy.leadTemporary', { from: lead.from_year, to: lead.to_year }),
        };
    }

    const stale = !!result && calculatedInputs !== JSON.stringify(form);

    // The finding: when wealth never crosses at the input appreciation,
    // name the nearest appreciation that flips the verdict (from the
    // sensitivity strip). E.g. "at 5%, buying pulls ahead in year 4".
    function flipHint() {
        if (!result || result.net_worth_break_even_year != null) return null;
        const cands = (result.sensitivity || [])
            .filter((p) => p.break_even_year != null)
            .sort((a, b) => a.appreciation - b.appreciation);
        if (!cands.length) return null;
        return t(locale, 'rentbuy.flipHint', {
            pct: formatPercentShort(cands[0].appreciation, locale),
            year: cands[0].break_even_year,
        });
    }

    function numberField(key) {
        if (key === 'down_payment') {
            const pct = form.dp_mode === 'percent';
            const cur = Number(form.dp_percent);
            const pcts = DP_PRESETS.includes(cur)
                ? DP_PRESETS
                : [...DP_PRESETS, cur].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
            // Toggle lives on the label line and there is no extra hint
            // row, so this cell keeps the exact same height as every other
            // input cell and the grid stays symmetric.
            const modes = [['amount', currency === 'USD' ? '$' : 'Rp'], ['percent', '%']];
            // for/id: the mode toggle buttons inside would otherwise take the label.
            return html`<label for="rb-dp">
                <span style="display:flex; align-items:center; justify-content:space-between; gap:6px">
                    <span>${t(locale, LABELS[key])}</span>
                    <span class="seg-toggle" role="group" aria-label=${t(locale, 'rentbuy.dpModeLabel')}>
                        ${modes.map(([mode, label]) => html`<button
                            type="button"
                            class=${form.dp_mode === mode ? 'btn-sm' : 'btn-ghost btn-sm'}
                            aria-pressed=${form.dp_mode === mode}
                            onClick=${() => setDpMode(mode)}>${label}</button>`)}
                    </span>
                </span>
                ${pct
                    ? html`<select id="rb-dp" value=${form.dp_percent} onChange=${(e) => set('dp_percent', e.target.value)}>
                            ${pcts.map((v) => html`<option value=${v}>${v}%</option>`)}
                        </select>`
                    : html`<${AmountInput} id="rb-dp" locale=${locale} value=${form.down_payment} onInput=${(e) => set('down_payment', e.target.value)} />`}
            </label>`;
        }
        // Blank is a valid answer for these; say what it means.
        const placeholder = key === 'closing_costs' ? t(locale, 'rentbuy.closingAuto')
            : key === 'fixed_years' ? t(locale, 'rentbuy.fixedAll') : undefined;
        const disabled = key === 'floating_rate_annual' && !hasFloating(form);
        return html`<label>${t(locale, LABELS[key])}
            ${RATE_FIELDS.includes(key)
                ? html`<input type="number" min="0" max="100" step="any" disabled=${disabled} value=${form[key]} onInput=${(e) => set(key, e.target.value)} />`
                : html`<${AmountInput} locale=${locale} placeholder=${placeholder} value=${form[key]} onInput=${(e) => set(key, e.target.value)} />`}
        </label>`;
    }

    // Rule-of-thumb band on the price-to-rent ratio.
    function priceBand(value) {
        if (value < 15) return { key: 'rentbuy.sigBandBuy', color: BUY_COLOR };
        if (value <= 20) return { key: 'rentbuy.sigBandGray', color: 'var(--muted)' };
        return { key: 'rentbuy.sigBandRent', color: RENT_COLOR };
    }

    function requiredText() {
        const req = result.required_appreciation;
        if (req == null) return t(locale, 'rentbuy.sigRequiredNever');
        if (req <= 0) return t(locale, 'rentbuy.sigAnyRate');
        return t(locale, 'rentbuy.perYear', { pct: formatFixed(req * 100, locale, 1) });
    }

    function maxInvestText() {
        const mi = result.max_invest_return;
        if (mi == null) return t(locale, 'rentbuy.sigMaxInvestNone');
        if (mi >= 1) return t(locale, 'rentbuy.sigAnyRate');
        return t(locale, 'rentbuy.perYear', { pct: formatFixed(mi * 100, locale, 1) });
    }

    function affordBand(share) {
        if (share <= 0.30) return { key: 'rentbuy.sigAffordComfortable', color: 'var(--success)' };
        if (share <= 0.40) return { key: 'rentbuy.sigAffordStretched', color: 'var(--chart-orange)' };
        return { key: 'rentbuy.sigAffordDanger', color: 'var(--danger)' };
    }

    // Cash payback of everything paid upfront; past the tenor it is not a
    // meaningful date, so say that instead of "1159 months".
    const tenorMonths = result ? (result.schedule.length - 1) * 12 : 0;
    function paybackText() {
        const m = result.break_even_months;
        if (m == null) return t(locale, result.monthly_saving > 0 ? 'rentbuy.paybackBeyond' : 'rentbuy.paybackNever');
        if (m === 0) return t(locale, 'rentbuy.paybackNow');
        if (m > tenorMonths) return t(locale, 'rentbuy.paybackBeyond');
        const years = Math.floor(m / 12), months = m % 12;
        if (!years) return t(locale, 'rentbuy.months', { months });
        return months ? t(locale, 'rentbuy.yearsMonths', { years, months }) : t(locale, 'rentbuy.years', { years });
    }

    function signalsPanel() {
        const ptr = result.price_to_rent;
        const band = ptr == null ? null : priceBand(ptr);
        const share = result.installment_share;
        const later = result.after_fixed?.installment_share;
        // Judge by the heavier of the two installments.
        const ab = share != null ? affordBand(Math.max(share, later ?? 0)) : null;
        const pct0 = (x) => `${formatFixed(x * 100, locale, 0)}%`;
        const shareText = later == null ? pct0(share) : t(locale, 'rentbuy.shareThen', { now: pct0(share), later: pct0(later), year: result.after_fixed.year });
        const wait = result.wait_advantage_vs_buy_now;
        const row = (label, value, color) => html`<div class="kv-row"><dt>${label}</dt><dd style=${color ? `color:${color}` : null}>${value}</dd></div>`;
        return html`<div class="card">
            <h3 class="smallcaps card-title">${t(locale, 'rentbuy.sigTitle')}</h3>
            <dl class="kv-list">
                ${row(t(locale, 'rentbuy.sigRequired'), requiredText())}
                ${row(t(locale, 'rentbuy.sigMaxInvest'), maxInvestText())}
                ${band && row(t(locale, 'rentbuy.sigPriceToRent'), `${formatFixed(ptr, locale, 1)}× · ${t(locale, band.key)}`, band.color)}
                ${row(html`${t(locale, 'rentbuy.cashPayback')} <${InfoTip} locale=${locale} tipKey="glossary.cashPayback" />`, paybackText())}
                ${wait != null && row(t(locale, 'rentbuy.sigWait', { years: result.waitYears }),
                    t(locale, wait >= 0 ? 'rentbuy.waitMore' : 'rentbuy.waitLess', { amount: cc(Math.abs(wait)) }))}
                ${ab && row(t(locale, 'rentbuy.sigAfford'), `${shareText} · ${t(locale, ab.key)}`, ab.color)}
            </dl>
            <p class="muted card-note">${t(locale, 'rentbuy.method')}</p>
        </div>`;
    }

    // One-line "why" behind the verdict (submitted values stashed on the
    // result). Each sentence is only used where it is true.
    function whyLine() {
        const w = result.whyInputs;
        const f = (x) => formatPercentShort(x, locale);
        const vars = { i: f(w.i), g: f(w.g), r: f(w.r), f: f(w.f) };
        const after = result.after_fixed;
        const topRate = Math.max(w.r, w.f ?? 0);
        if (result.net_worth_break_even_year != null) {
            if (result.monthly_saving >= 0 && (!after || after.monthly_buy <= after.monthly_rent)) return t(locale, 'rentbuy.whyCheaperMonthly');
            return t(locale, w.g > 0 ? 'rentbuy.whyHouseGains' : 'rentbuy.whyRentAvoided', vars);
        }
        if (w.i >= w.g && !w.loan) return t(locale, 'rentbuy.whyInvestNoLoan', vars);
        if (w.i >= w.g && w.i >= topRate) return t(locale, 'rentbuy.whyInvestLeads', { ...vars, r: f(topRate) });
        if (w.loan && w.f != null && w.f >= w.g) return t(locale, 'rentbuy.whyFloatingDrags', vars);
        if (w.loan && w.r >= w.g) return t(locale, 'rentbuy.whyMortgageDrags', vars);
        return t(locale, 'rentbuy.whyFrictionWins', vars);
    }

    // What the closing-cost estimate consists of and when it is off.
    function closingNote() {
        if (!result.closingEstimated) return null;
        const b = result.closing_breakdown;
        return b
            ? t(locale, 'rentbuy.closingNote', { tax: cc(b.transfer_tax), notary: cc(b.notary), bank: cc(b.bank) })
            : t(locale, 'rentbuy.closingNoteUs');
    }

    // Buy and rent side by side: replaces ten single-number cards, several
    // of which repeated the verdict.
    function comparisonTable() {
        const years = result.schedule.length - 1;
        const after = result.after_fixed;
        const note = closingNote();
        const cell = (v) => html`<td class="num" title=${full(v)}>${cc(v)}</td>`;
        return html`<div class="rb-compare"><div class="ledger-table-wrap"><table>
            <thead><tr>
                <th scope="col"><span class="visually-hidden">${t(locale, 'rentbuy.tableItem')}</span></th>
                <th scope="col" class="num">${t(locale, 'rentbuy.colBuy')}</th>
                <th scope="col" class="num">${t(locale, 'rentbuy.colRent')}</th>
            </tr></thead>
            <tbody>
                <tr><th scope="row">${t(locale, 'rentbuy.downPayment')}</th>${cell(result.upfront_buy - result.closing_costs)}<td class="num muted">${t(locale, 'rentbuy.invested')}</td></tr>
                <tr><th scope="row">${t(locale, result.closingEstimated ? 'rentbuy.rowClosingEst' : 'rentbuy.rowClosing')}</th>${cell(result.closing_costs)}<td class="num muted">${t(locale, 'rentbuy.invested')}</td></tr>
                <tr><th scope="row">${t(locale, 'rentbuy.rowMonthly')}</th>${cell(result.monthly_buy)}${cell(result.monthly_rent)}</tr>
                ${after && html`<tr><th scope="row">${t(locale, 'rentbuy.rowMonthlyFloating', { year: after.year })}</th>${cell(after.monthly_buy)}${cell(after.monthly_rent)}</tr>`}
                <tr><th scope="row">${t(locale, 'rentbuy.interestPaid')}</th>${cell(result.total_interest_paid)}<td class="num muted">-</td></tr>
                <tr class="rb-compare__total"><th scope="row">${t(locale, 'rentbuy.rowWealth', { years })}</th>${cell(result.end_buyer_net_worth)}${cell(result.end_renter_net_worth)}</tr>
            </tbody>
        </table></div>
        ${note && html`<p class="muted card-note">${note}</p>`}</div>`;
    }

    function group(titleKey, keys) {
        return html`<div style="margin-top:12px">
            <div class="smallcaps">${t(locale, titleKey)}</div>
            <div class="entry-grid" style="--cols:3; margin-top:8px">
                ${keys.map(numberField)}
            </div>
        </div>`;
    }

    const v = verdict();
    const flip = flipHint();
    const why = result ? whyLine() : null;
    const baseRate = result ? Math.round(result.whyInputs.g * 10000) / 10000 : null;
    const lead = result?.temporary_buyer_lead;
    // Compact card figures ("Rp1,67 M") with the exact value on hover, so
    // house-scale numbers never overflow their pill.
    const cc = (value) => formatCompactCurrency(value, locale, currency);
    const full = (value) => formatCurrency(value, locale, currency);

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.rentBuy" />
        <div class="page-head"><h1>${t(locale, 'nav.rentBuy')}</h1><p class="muted">${t(locale, 'rentbuy.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale, 'howto.rentbuy1'), t(locale, 'howto.rentbuy2'), t(locale, 'howto.rentbuy3'), t(locale, 'howto.rentbuy4'), t(locale, 'howto.rentbuy5')]} />
        <div class="card">
            ${group('rentbuy.groupFinancing', GROUP_FINANCING)}
            ${group('rentbuy.groupMonthly', GROUP_MONTHLY)}
            <details style="margin-top:12px">
                <summary style="cursor:pointer; font-size:var(--fs-sm)">${t(locale, 'rentbuy.groupMarket')}</summary>
                <div class="entry-grid" style="--cols:3; margin-top:8px">
                    ${GROUP_MARKET.map(numberField)}
                </div>
            </details>
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
                <button onClick=${() => onCompare()} disabled=${loading}>${loading ? t(locale, 'rentbuy.comparing') : t(locale, 'rentbuy.compare')}</button>
                <${ShareLink} route="rent-buy" state=${{ inputs: { ...form, rates_pct: 1 } }} locale=${locale} />
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
        </div>
        ${result && html`<div data-results class="results-anchor" aria-labelledby="results-heading">
            <h2 id="results-heading" class="results-heading" tabindex="-1">${t(locale, 'results.title')}</h2>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${v && html`<div class="card" style=${`border-left:4px solid ${v.tone}`}>
                <div class="amount" title=${full(Math.abs(result.net_advantage_buy_minus_rent))} style=${`font-size:var(--fs-lg); color:${v.tone}`}>${v.text}</div>
                ${why && html`<div style="font-size:var(--fs-sm); margin-top:4px">${why}</div>`}
                ${v.sub && html`<div style="font-size:var(--fs-sm); margin-top:4px">${v.sub}</div>`}
                ${flip && html`<div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${flip}</div>`}
            </div>`}
            <${NetWorthChart} schedule=${result.schedule} breakEvenYear=${result.net_worth_break_even_year ?? lead?.from_year}
                note=${t(locale, result.net_worth_break_even_year != null || lead ? 'rentbuy.nwCaption' : 'rentbuy.nwCaptionNever')} settings=${settings} />
            ${comparisonTable()}
            ${signalsPanel()}
            ${Array.isArray(result.sensitivity) && result.sensitivity.length > 0 && html`<div class="card">
                <h3 class="smallcaps card-title">${t(locale, 'rentbuy.sensTitle')}</h3>
                <p class="muted card-note">${t(locale, 'rentbuy.sensCaption')}</p>
                <ul class="rb-chips">
                    ${result.sensitivity.map((pt) => html`<li class=${pt.appreciation === baseRate ? 'current' : null}>
                        <strong>${formatPercentShort(pt.appreciation, locale)}</strong>${pt.appreciation === baseRate ? html` <span class="muted">(${t(locale, 'rentbuy.sensYours')})</span>` : ''}: ${pt.break_even_year == null ? t(locale, 'rentbuy.sensRent') : t(locale, 'rentbuy.sensBuy', { year: pt.break_even_year })}
                    </li>`)}
                </ul>
            </div>`}
            <details class="rb-cash">
                <summary>${t(locale, 'rentbuy.cashDetails')}</summary>
                <${RentBuyChart} schedule=${result.schedule} breakEvenMonths=${result.break_even_months} settings=${settings} />
            </details>
        </div>`}
        <${RelatedCalcs} current="rent-buy" settings=${settings} />
    </div>`;
}
