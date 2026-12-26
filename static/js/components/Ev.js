import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { evComparison } from '../api.js';
import { formatCurrency } from '../utils.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { InfoTip } from './InfoTip.js';
import { ResultStatus } from './ResultStatus.js';
import { EvChart } from './EvChart.js';

// Provincial PKB presets. Only rates traced to a regulation ship here;
// everything else goes through "custom".
//   DKI: 2% first private car, no opsen (Perda DKI 1/2024; DKI is exempt
//        from the UU HKPD opsen).
//   Jawa Barat: 1.12% first car + 66% opsen (UU HKPD; Kemenkeu DJPK).
const PROVINCES = {
    dki: { rate: 2, opsen: 0 },
    jabar: { rate: 1.12, opsen: 66 },
    custom: null,
};
// Body-type weight (bobot), Permendagri 11/2026.
const BODIES = { sedan: 1.025, minibus: 1.05, pickup: 1.085 };

// Inputs are grouped by car: everything you look up for one car (brochure,
// workshop, STNK notice) sits in that car's panel; shared assumptions on top.
const ICE_FIELDS = [
    ['price_ice', 'ev.priceIce'],
    ['fuel_price_per_liter', 'ev.fuelPrice'],
    ['fuel_km_per_liter', 'ev.fuelEff'],
    ['service_ice_per_month', 'ev.serviceIce'],
    ['five_year_fee_ice', 'ev.fiveYearIce'],
];
const EV_FIELDS = [
    ['price_ev', 'ev.priceEv'],
    ['battery_kwh', 'ev.battery'],
    ['electricity_price_per_kwh', 'ev.elecPrice'],
    ['ev_kwh_per_100km', 'ev.evUse'],
    ['service_ev_per_month', 'ev.serviceEv'],
    ['five_year_fee_ev', 'ev.fiveYearEv'],
];
// Blank means "not given": NJKB falls back to price, tax falls back to the estimate.
const OPTIONAL = ['njkb_ice', 'njkb_ev', 'tax_ice_per_year', 'tax_ev_per_year'];
// Zero here is meaningless (division by zero, or a free tank of petrol).
const POSITIVE = ['fuel_price_per_liter', 'fuel_km_per_liter', 'ev_kwh_per_100km'];
const NUMERIC = ['km_per_month', ...ICE_FIELDS.map(f => f[0]), ...EV_FIELDS.map(f => f[0]), 'ev_pkb_discount_pct', 'pkb_rate_pct', 'opsen_pct'];

const DEFAULTS = {
    km_per_month: 1500, province: 'dki', pkb_rate_pct: 2, opsen_pct: 66,
    price_ice: 250000000, body_ice: 'minibus', fuel_price_per_liter: 10000, fuel_km_per_liter: 12,
    service_ice_per_month: 500000, five_year_fee_ice: 300000, njkb_ice: '', tax_ice_per_year: '',
    price_ev: 300000000, body_ev: 'minibus', battery_kwh: 50, electricity_price_per_kwh: 1444, ev_kwh_per_100km: 15,
    service_ev_per_month: 200000, five_year_fee_ev: 300000, ev_pkb_discount_pct: 0, njkb_ev: '', tax_ev_per_year: '',
};

/** Share links from before this layout lack `province`: they meant manual
 *  tax (or none at all), so reproduce that instead of today's estimate. */
function migrateShared(inputs) {
    if ('province' in inputs) return { ...DEFAULTS, ...inputs };
    return {
        ...DEFAULTS, ...inputs,
        province: 'custom', pkb_rate_pct: 0, opsen_pct: 0, battery_kwh: 0,
        tax_ice_per_year: inputs.tax_ice_per_year ?? 0,
        tax_ev_per_year: inputs.tax_ev_per_year ?? 0,
        five_year_fee_ice: inputs.five_year_fee_ice ?? 0,
        five_year_fee_ev: inputs.five_year_fee_ev ?? 0,
    };
}

function toPayload(form) {
    const preset = PROVINCES[form.province];
    const num = (v) => Number(v);
    const opt = (v) => (v === '' || v == null ? null : Number(v));
    const payload = Object.fromEntries(NUMERIC.map(k => [k, num(form[k])]));
    for (const k of OPTIONAL) payload[k] = opt(form[k]);
    payload.pkb_rate_pct = preset ? preset.rate : num(form.pkb_rate_pct);
    payload.opsen_pct = preset ? preset.opsen : num(form.opsen_pct);
    payload.bobot_ice = BODIES[form.body_ice] ?? BODIES.minibus;
    payload.bobot_ev = BODIES[form.body_ev] ?? BODIES.minibus;
    return payload;
}

export function Ev({ settings }) {
    const locale = settings.locale;
    const currency = settings.currency;
    const [form, setForm] = useState({ ...DEFAULTS });
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [calculatedInputs, setCalculatedInputs] = useState(null);

    useEffect(() => {
        const shared = readSharedState();
        if (shared && shared.inputs) onCompare(migrateShared(shared.inputs));
    }, []);

    function set(key, value) {
        setForm({ ...form, [key]: value });
    }

    const labelOf = (key) => {
        const all = [...ICE_FIELDS, ...EV_FIELDS, ['km_per_month', 'ev.kmMonth'], ['ev_pkb_discount_pct', 'ev.evDiscount'],
            ['pkb_rate_pct', 'ev.rate'], ['opsen_pct', 'ev.opsen'], ['njkb_ice', 'ev.njkb'], ['njkb_ev', 'ev.njkb'],
            ['tax_ice_per_year', 'ev.taxManual'], ['tax_ev_per_year', 'ev.taxManual']];
        const hit = all.find(([k]) => k === key);
        return hit ? t(locale, hit[1]) : key;
    };

    function validate(payload) {
        for (const key of [...NUMERIC, ...OPTIONAL]) {
            const v = payload[key];
            if (v === null && OPTIONAL.includes(key)) continue;
            const field = labelOf(key);
            if (!Number.isFinite(v) || v < 0) return t(locale, 'ev.errNonNegative', { field });
            if (POSITIVE.includes(key) && v <= 0) return t(locale, 'ev.errPositive', { field });
        }
        if (payload.ev_pkb_discount_pct > 100 || payload.opsen_pct > 100) {
            return t(locale, 'ev.errPercent', { field: labelOf(payload.ev_pkb_discount_pct > 100 ? 'ev_pkb_discount_pct' : 'opsen_pct'), max: 100 });
        }
        if (payload.pkb_rate_pct > 10) return t(locale, 'ev.errPercent', { field: labelOf('pkb_rate_pct'), max: 10 });
        return '';
    }

    async function onCompare(inputsOverride) {
        const inputs = inputsOverride || form;
        const payload = toPayload(inputs);
        const invalid = validate(payload);
        if (inputsOverride) setForm(inputs);
        if (invalid) { setError(invalid); return; }
        setLoading(true); setError('');
        try {
            const data = await evComparison(payload);
            data.calculatedAt = new Date().toISOString();
            setResult(data);
            setCalculatedInputs(JSON.stringify(inputs));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) {
            setError(e.status === 422 ? t(locale, 'ev.errRejected') : e.message);
        } finally { setLoading(false); }
    }

    const money = (v) => formatCurrency(v, locale, currency);
    const num = (v, digits = 0) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(v);
    const years = (months) => num(months / 12, 1);
    const horizonYears = result ? Math.round(result.horizon_months / 12) : 15;

    function verdict() {
        if (!result) return null;
        const months = result.break_even_months;
        switch (result.outcome) {
            case 'ev_pays_back':
                return { tone: 'var(--success)', text: t(locale, 'ev.verdictPaysBack', { months, years: years(months) }) };
            case 'ev_cheaper_always':
                return { tone: 'var(--success)', text: t(locale, 'ev.verdictAlways', { years: horizonYears }) };
            case 'ice_catches_up':
                return { tone: 'var(--danger)', text: t(locale, 'ev.verdictIceCatches', { months, years: years(months) }) };
            default:
                return {
                    tone: 'var(--danger)',
                    text: t(locale, 'ev.verdictNever', { years: horizonYears, amount: money(result.total_ev - result.total_ice) }),
                };
        }
    }

    function field([key, labelKey]) {
        return html`<label>${t(locale, labelKey)}
            <${AmountInput} locale=${locale} value=${form[key]} onInput=${e => set(key, e.target.value)} />
        </label>`;
    }

    function bodySelect(key) {
        return html`<label>${t(locale, 'ev.body')}
            <select value=${form[key]} onChange=${e => set(key, e.target.value)}>
                ${Object.keys(BODIES).map(b => html`<option value=${b}>${t(locale, `ev.body_${b}`)}</option>`)}
            </select>
        </label>`;
    }

    function taxDetails(prefix) {
        const sfx = prefix === 'ice' ? 'ice' : 'ev';
        return html`<details style="margin-top:8px">
            <summary style="cursor:pointer; font-size:var(--fs-sm)">${t(locale, 'ev.taxAdvanced')}</summary>
            <div class="entry-grid" style="--cols:2; margin-top:8px">
                ${bodySelect(`body_${sfx}`)}
                ${field([`njkb_${sfx}`, 'ev.njkb'])}
                ${field([`tax_${sfx}_per_year`, 'ev.taxManual'])}
            </div>
        </details>`;
    }

    /** One line showing how the annual PKB was reached. */
    function taxWorking(tax, labelKey) {
        const car = t(locale, labelKey);
        if (!tax.estimated) return t(locale, 'ev.workManual', { car, amount: money(tax.per_year) });
        let line = t(locale, 'ev.workEstimate', {
            car, njkb: money(tax.njkb), bobot: num(tax.bobot, 3), rate: num(tax.rate_pct, 2), pokok: money(tax.pokok),
        });
        if (tax.opsen > 0) line += ' ' + t(locale, 'ev.workOpsen', { amount: money(tax.opsen) });
        if (tax.discount > 0) line += ' ' + t(locale, 'ev.workDiscount', { amount: money(tax.discount) });
        return `${line} = ${money(tax.per_year)}${t(locale, 'ev.perYear')}`;
    }

    const v = verdict();
    const avgSaving = result ? result.monthly_ice_avg - result.monthly_ev_avg : 0;
    const stale = !!result && calculatedInputs !== JSON.stringify(form);
    const crossMonth = result && (result.outcome === 'ev_pays_back' || result.outcome === 'ice_catches_up') ? result.break_even_months : null;

    // Breakdown rows: [label, ice, ev, per-month ice, per-month ev, sub-note].
    const rows = result ? [
        ['ev.rowPurchase', result.breakdown_ice.purchase, result.breakdown_ev.purchase],
        ['ev.rowEnergy', result.breakdown_ice.energy, result.breakdown_ev.energy, result.breakdown_ice.energy_per_month, result.breakdown_ev.energy_per_month],
        ['ev.rowService', result.breakdown_ice.service, result.breakdown_ev.service, result.breakdown_ice.service_per_month, result.breakdown_ev.service_per_month],
        ['ev.rowTax', result.breakdown_ice.yearly_tax, result.breakdown_ev.yearly_tax, null, null, [result.tax_ice.per_year, result.tax_ev.per_year]],
        ['ev.rowFee', result.breakdown_ice.five_year_fee, result.breakdown_ev.five_year_fee],
    ] : [];

    function deltaCell(ice, ev) {
        const d = ice - ev; // positive: EV spends less
        if (Math.abs(d) < 0.5) return html`<td class="num muted">${money(0)}</td>`;
        const good = d > 0;
        return html`<td class="num" style=${`color:${good ? 'var(--success)' : 'var(--danger)'}`}>
            ${good ? '▲ ' : '▼ '}${money(Math.abs(d))}
            <span class="visually-hidden">${t(locale, good ? 'ev.deltaEvLess' : 'ev.deltaEvMore')}</span>
        </td>`;
    }

    const sub = (text) => html`<div class="muted" style="font-size:var(--fs-xs)">${text}</div>`;

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.ev" />
        <div class="page-head"><h1>${t(locale, 'home.evTitle')}</h1><p class="muted">${t(locale, 'ev.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale,'howto.ev1'), t(locale,'howto.ev2'), t(locale,'howto.ev3')]} />
        <div class="card">
            <div class="smallcaps">${t(locale, 'ev.groupShared')}</div>
            <div class="entry-grid" style="--cols:3; margin-top:8px">
                ${field(['km_per_month', 'ev.kmMonth'])}
                <label>${t(locale, 'ev.province')}
                    <select value=${form.province} onChange=${e => set('province', e.target.value)}>
                        ${Object.keys(PROVINCES).map(p => html`<option value=${p}>${t(locale, `ev.province_${p}`)}</option>`)}
                    </select>
                </label>
                ${form.province === 'custom' && html`${field(['pkb_rate_pct', 'ev.rate'])}${field(['opsen_pct', 'ev.opsen'])}`}
            </div>
            <div class="ev-panels">
                <fieldset class="ev-panel">
                    <legend>${t(locale, 'ev.panelIce')}</legend>
                    <div class="entry-grid" style="--cols:2">${ICE_FIELDS.map(field)}</div>
                    ${taxDetails('ice')}
                </fieldset>
                <fieldset class="ev-panel">
                    <legend>${t(locale, 'ev.panelEv')}</legend>
                    <div class="entry-grid" style="--cols:2">
                        ${EV_FIELDS.map(field)}
                        ${field(['ev_pkb_discount_pct', 'ev.evDiscount'])}
                    </div>
                    ${taxDetails('ev')}
                </fieldset>
            </div>
            <p class="muted" style="font-size:var(--fs-sm); margin:8px 0 0">${t(locale, 'ev.taxHint')}</p>
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
                <button onClick=${()=>onCompare()} disabled=${loading}>${loading ? t(locale, 'ev.comparing') : t(locale, 'ev.compare')}</button>
                <${ShareLink} route="ev" state=${{ inputs: form }} locale=${locale} />
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
        </div>
        ${result && html`<div data-results class="results-anchor" aria-labelledby="results-heading">
            <h2 id="results-heading" class="results-heading" tabindex="-1">${t(locale, 'results.title')}</h2>
            <${ResultStatus} locale=${locale} stale=${stale} />
            <div class="card" style=${`border-left:4px solid ${v.tone}`}>
                <div class="amount" style=${`font-size:var(--fs-lg); color:${v.tone}`}>${v.text} <${InfoTip} locale=${locale} tipKey="glossary.evBreakEven" /></div>
                <div style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'ev.totals', { years: horizonYears, ice: money(result.total_ice), ev: money(result.total_ev) })}</div>
                <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'ev.method')}</div>
            </div>
            <div class="summary-cards">
                <div class="card"><div class="smallcaps">${t(locale, 'ev.monthlyIce')}</div><div class="amount">${money(result.monthly_ice_avg)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'ev.monthlyEv')}</div><div class="amount">${money(result.monthly_ev_avg)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, avgSaving >= 0 ? 'ev.saving' : 'ev.extraCost')}</div><div class="amount" style="color:${avgSaving >= 0 ? 'var(--success)' : 'var(--danger)'}">${avgSaving >= 0 ? '▲ ' : '▼ '}${money(Math.abs(avgSaving))}</div></div>
                ${result.range_km != null && html`<div class="card"><div class="smallcaps">${t(locale, 'ev.range')}</div><div class="amount" style="font-size:var(--fs-md)">${num(result.range_km)} km</div>${sub(t(locale, 'ev.fullCharge', { amount: money(result.full_charge_cost) }))}</div>`}
            </div>
            <div class="card">
                <div class="smallcaps">${t(locale, 'ev.breakdownTitle', { years: horizonYears })}</div>
                <div class="ledger-table-wrap" style="margin-top:8px"><table>
                    <caption class="visually-hidden">${t(locale, 'ev.breakdownTitle', { years: horizonYears })}</caption>
                    <thead><tr>
                        <th scope="col">${t(locale, 'ev.colCost')}</th>
                        <th scope="col" class="num">${t(locale, 'ev.chartIce')}</th>
                        <th scope="col" class="num">${t(locale, 'ev.chartEv')}</th>
                        <th scope="col" class="num">${t(locale, 'ev.colDelta')}</th>
                    </tr></thead>
                    <tbody>
                        ${rows.map(([key, ice, ev, mIce, mEv, perYear]) => html`<tr>
                            <th scope="row" style="background:none; text-transform:none; letter-spacing:0; font-size:var(--fs-base); color:var(--ink); font-weight:500">${t(locale, key)}</th>
                            <td class="num">${money(ice)}${mIce != null && sub(`${money(mIce)}${t(locale, 'ev.perMonth')}`)}${perYear && sub(`${money(perYear[0])}${t(locale, 'ev.perYear')}`)}</td>
                            <td class="num">${money(ev)}${mEv != null && sub(`${money(mEv)}${t(locale, 'ev.perMonth')}`)}${perYear && sub(`${money(perYear[1])}${t(locale, 'ev.perYear')}`)}</td>
                            ${deltaCell(ice, ev)}
                        </tr>`)}
                        <tr>
                            <th scope="row" style="background:none; text-transform:none; letter-spacing:0; font-size:var(--fs-base); color:var(--ink); font-weight:700">${t(locale, 'ev.rowTotal', { years: horizonYears })}</th>
                            <td class="num" style="font-weight:700">${money(result.breakdown_ice.total)}</td>
                            <td class="num" style="font-weight:700">${money(result.breakdown_ev.total)}</td>
                            ${deltaCell(result.breakdown_ice.total, result.breakdown_ev.total)}
                        </tr>
                    </tbody>
                </table></div>
                <p class="muted" style="font-size:var(--fs-xs); margin:8px 0 0">${t(locale, 'ev.deltaLegend')}</p>
                <ul class="muted" style="font-size:var(--fs-sm); margin:8px 0 0; padding-left:18px">
                    <li>${taxWorking(result.tax_ice, 'ev.chartIce')}</li>
                    <li>${taxWorking(result.tax_ev, 'ev.chartEv')}</li>
                </ul>
            </div>
            <${EvChart} cumulative=${result.cumulative} crossMonth=${crossMonth} settings=${settings} />
        </div>`}
        <${RelatedCalcs} current="ev" settings=${settings} />
    </div>`;
}
