import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { evComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, formatPercentShort } from '../utils.js';
import { fieldError } from '../validate.js';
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
// evDiscount: both exempt battery EVs as of December 2026 (Kepgub DKI
// 446/2026; Bapenda Jabar, 9 December 2026). Recheck when 2027 rules land.
const PROVINCES = {
    dki: { rate: 2, opsen: 0, evDiscount: 100 },
    jabar: { rate: 1.12, opsen: 66, evDiscount: 100 },
    custom: null,
};
// Body-type weight (bobot), Permendagri 11/2026.
const BODIES = { sedan: 1.025, minibus: 1.05, pickup: 1.085 };
// Rupiah price shortcuts, December 2026: Pertamina (Jabodetabek) and PLN
// Q4 2026 non-subsidised household tariffs.
const FUELS = [['ev.fuelPertamax', 15950], ['ev.fuelPertalite', 10000]];
const TARIFFS = [['ev.tariff3500', 1699.53], ['ev.tariff1300', 1444.7], ['ev.tariff900', 1352]];

// Inputs are grouped by car: everything you look up for one car (brochure,
// workshop, STNK notice) sits in that car's panel; shared assumptions on top.
const ICE_FIELDS = [
    ['price_ice', 'ev.priceIce'],
    ['fuel_price_per_liter', 'ev.fuelPrice'],
    ['fuel_km_per_liter', 'ev.fuelEff'],
    ['service_ice_per_month', 'ev.serviceIce'],
    ['five_year_fee_ice', 'ev.fiveYearIce'],
    ['resale_ice', 'ev.resale'],
];
const EV_FIELDS = [
    ['price_ev', 'ev.priceEv'],
    ['battery_kwh', 'ev.battery'],
    ['electricity_price_per_kwh', 'ev.elecPrice'],
    ['ev_kwh_per_100km', 'ev.evUse'],
    ['public_share_pct', 'ev.publicShare'],
    ['public_price_per_kwh', 'ev.publicPrice'],
    ['charging_loss_pct', 'ev.chargingLoss'],
    ['service_ev_per_month', 'ev.serviceEv'],
    ['five_year_fee_ev', 'ev.fiveYearEv'],
    ['resale_ev', 'ev.resale'],
    ['ev_pkb_discount_pct', 'ev.evDiscount'],
];
const SHARED_FIELDS = [['own_years', 'ev.ownYears'], ['km_per_month', 'ev.kmMonth'], ['pkb_rate_pct', 'ev.rate'], ['opsen_pct', 'ev.opsen']];
const TAX_FIELDS = [['njkb_ice', 'ev.njkb'], ['njkb_ev', 'ev.njkb'], ['tax_ice_per_year', 'ev.taxManual'], ['tax_ev_per_year', 'ev.taxManual']];
// Blank means "not given": NJKB falls back to price, tax and resale to an estimate.
const OPTIONAL = ['njkb_ice', 'njkb_ev', 'tax_ice_per_year', 'tax_ev_per_year', 'resale_ice', 'resale_ev'];
// Blank or zero would make a car or its energy free. Other blanks count as 0.
const POSITIVE = ['own_years', 'km_per_month', 'price_ice', 'price_ev', 'fuel_price_per_liter', 'fuel_km_per_liter', 'electricity_price_per_kwh', 'ev_kwh_per_100km'];
const MAX = { own_years: 15, pkb_rate_pct: 10, opsen_pct: 100, ev_pkb_discount_pct: 100, public_share_pct: 100, charging_loss_pct: 50 };
const NUMERIC = [...SHARED_FIELDS, ...ICE_FIELDS, ...EV_FIELDS].map(([key]) => key).filter((key) => !OPTIONAL.includes(key));

function defaultsFor(currency) {
    const usd = currency === 'USD';
    return {
        own_years: 5, km_per_month: 1500, province: 'dki', pkb_rate_pct: 2, opsen_pct: 66,
        price_ice: usd ? 25000 : 250000000, body_ice: 'minibus', fuel_price_per_liter: usd ? 1 : 15950, fuel_km_per_liter: 12,
        service_ice_per_month: usd ? 25 : 250000, five_year_fee_ice: usd ? 30 : 300000, resale_ice: '', njkb_ice: '', tax_ice_per_year: '',
        price_ev: usd ? 30000 : 300000000, body_ev: 'minibus', battery_kwh: 50, electricity_price_per_kwh: usd ? 0.1 : 1699.53, ev_kwh_per_100km: 15,
        public_share_pct: 20, public_price_per_kwh: usd ? 0.15 : 2466.78, charging_loss_pct: 12,
        service_ev_per_month: usd ? 15 : 150000, five_year_fee_ev: usd ? 30 : 300000, resale_ev: '', ev_pkb_discount_pct: 100, njkb_ev: '', tax_ev_per_year: '',
    };
}

/** Older share links lack fields added later. Fill those with what the page
 *  assumed at the time, so the link keeps its numbers. */
function migrateShared(inputs) {
    const base = { ...defaultsFor('IDR'), ev_pkb_discount_pct: 0 };
    // Before ownership period and resale: 15 years, nothing back, home charging.
    if (!('own_years' in inputs)) {
        Object.assign(base, { own_years: 15, resale_ice: 0, resale_ev: 0, public_share_pct: 0, charging_loss_pct: 0 });
    }
    // Before provinces: tax was entered by hand, or not at all.
    if (!('province' in inputs)) {
        Object.assign(base, {
            province: 'custom', pkb_rate_pct: 0, opsen_pct: 0, battery_kwh: 0,
            tax_ice_per_year: 0, tax_ev_per_year: 0, five_year_fee_ice: 0, five_year_fee_ev: 0,
        });
    }
    const given = Object.fromEntries(Object.entries(inputs).filter(([, v]) => v != null));
    return { ...base, ...given };
}

function toPayload(form) {
    const preset = PROVINCES[form.province];
    const num = (v) => Number(v);
    const opt = (v) => (v === '' || v == null ? null : Number(v));
    const payload = Object.fromEntries(NUMERIC.map(k => [k, num(form[k])]));
    for (const k of OPTIONAL) payload[k] = opt(form[k]);
    payload.pkb_rate_pct = preset ? preset.rate : num(form.pkb_rate_pct);
    payload.opsen_pct = preset ? preset.opsen : num(form.opsen_pct);
    payload.estimate_resale = true;
    payload.bobot_ice = BODIES[form.body_ice] ?? BODIES.minibus;
    payload.bobot_ev = BODIES[form.body_ev] ?? BODIES.minibus;
    return payload;
}

export function Ev({ settings }) {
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
        if (shared && shared.inputs) onCompare(migrateShared(shared.inputs));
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

    function setProvince(province) {
        const preset = PROVINCES[province];
        setForm({ ...form, province, ...(preset && { ev_pkb_discount_pct: preset.evDiscount }) });
    }

    /** Field checks mirroring src/calc/ev.rs; both cars share labels, so the
     *  message names the car. */
    function validate(inputs) {
        const custom = inputs.province === 'custom';
        const rules = (fields, car) => fields
            .filter(([key]) => custom || (key !== 'pkb_rate_pct' && key !== 'opsen_pct'))
            .map(([key, label]) => {
                const gt = POSITIVE.includes(key) || (key === 'public_price_per_kwh' && Number(inputs.public_share_pct) > 0);
                return { key, text: car ? `${t(locale, car)}: ${t(locale, label)}` : t(locale, label), min: 0, gt, optional: !gt, max: MAX[key], int: key === 'own_years' };
            });
        return fieldError(inputs, [
            ...rules(SHARED_FIELDS),
            ...rules([...ICE_FIELDS, ...TAX_FIELDS.filter(([k]) => k.includes('ice'))], 'ev.panelIce'),
            ...rules([...EV_FIELDS, ...TAX_FIELDS.filter(([k]) => k.includes('_ev'))], 'ev.panelEv'),
        ], locale);
    }

    async function onCompare(inputsOverride) {
        const inputs = inputsOverride || form;
        const payload = toPayload(inputs);
        const invalid = validate(inputs);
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
    const cc = (v) => formatCompactCurrency(v, locale, currency);
    const horizonYears = result ? Math.round(result.horizon_months / 12) : 15;

    // The headline compares the cost of owning each car until it is sold;
    // the month the running savings win back the price gap comes second.
    function verdict() {
        if (!result) return null;
        const saved = result.net_ice - result.net_ev;
        const vars = { years: horizonYears, amount: cc(Math.abs(saved)) };
        const crossing = {
            ev_pays_back: 'ev.crossPaysBack', ev_cheaper_always: 'ev.crossAlways',
            ice_catches_up: 'ev.crossIceCatches', never_within_horizon: 'ev.crossNever',
        }[result.outcome];
        return {
            tone: Math.abs(saved) < 1 ? 'var(--ink)' : saved > 0 ? 'var(--success)' : 'var(--danger)',
            text: t(locale, Math.abs(saved) < 1 ? 'ev.verdictSame' : saved > 0 ? 'ev.verdictEv' : 'ev.verdictIce', vars),
            cross: t(locale, crossing, { months: result.break_even_months, years: horizonYears }),
        };
    }

    /** Rupiah price shortcut; anything else in the box reads as "custom". */
    function priceSelect(key, labelKey, options) {
        const hit = options.find(([, price]) => price === Number(form[key]));
        return html`<label>${t(locale, labelKey)}
            <select value=${hit ? String(hit[1]) : ''} onChange=${e => set(key, e.target.value === '' ? '' : Number(e.target.value))}>
                ${options.map(([label, price]) => html`<option value=${String(price)}>${t(locale, label)}</option>`)}
                <option value="">${t(locale, 'ev.priceCustom')}</option>
            </select>
        </label>`;
    }

    function field([key, labelKey]) {
        const input = html`<label>${t(locale, labelKey)}
            <${AmountInput} locale=${locale} value=${form[key]} onInput=${e => set(key, e.target.value)}
                placeholder=${key.startsWith('resale') ? t(locale, 'ev.resalePh') : null} />
        </label>`;
        if (currency === 'IDR' && key === 'fuel_price_per_liter') return html`${priceSelect(key, 'ev.fuelKind', FUELS)}${input}`;
        if (currency === 'IDR' && key === 'electricity_price_per_kwh') return html`${priceSelect(key, 'ev.tariffKind', TARIFFS)}${input}`;
        return input;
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
        if (!(tax.opsen > 0) && !(tax.discount > 0)) return line + t(locale, 'ev.perYear');
        return `${line} = ${money(tax.per_year)}${t(locale, 'ev.perYear')}`;
    }

    const v = verdict();
    const avgSaving = result ? result.monthly_ice_avg - result.monthly_ev_avg : 0;
    const stale = !!result && calculatedInputs !== JSON.stringify(form);
    const crossMonth = result && (result.outcome === 'ev_pays_back' || result.outcome === 'ice_catches_up') ? result.break_even_months : null;

    const hasResale = !!result && (result.resale_ice.value > 0 || result.resale_ev.value > 0);

    // Breakdown rows: [label, ice, ev, per-month ice, per-month ev, per year, share of price].
    const rows = result ? [
        ['ev.rowPurchase', result.breakdown_ice.purchase, result.breakdown_ev.purchase],
        ['ev.rowEnergy', result.breakdown_ice.energy, result.breakdown_ev.energy, result.breakdown_ice.energy_per_month, result.breakdown_ev.energy_per_month],
        ['ev.rowService', result.breakdown_ice.service, result.breakdown_ev.service, result.breakdown_ice.service_per_month, result.breakdown_ev.service_per_month],
        ['ev.rowTax', result.breakdown_ice.yearly_tax, result.breakdown_ev.yearly_tax, null, null, [result.tax_ice.per_year, result.tax_ev.per_year]],
        ['ev.rowFee', result.breakdown_ice.five_year_fee, result.breakdown_ev.five_year_fee],
        ...(hasResale ? [['ev.rowResale', -result.resale_ice.value, -result.resale_ev.value, null, null, null,
            [result.resale_ice.value / result.breakdown_ice.purchase, result.resale_ev.value / result.breakdown_ev.purchase]]] : []),
    ] : [];

    function deltaCell(ice, ev) {
        const d = ice - ev; // positive: EV spends less
        if (Math.abs(d) < 0.5) return html`<td class="num muted">${cc(0)}</td>`;
        const good = d > 0;
        return html`<td class="num" title=${money(Math.abs(d))} style=${`color:${good ? 'var(--success)' : 'var(--danger)'}`}>
            ${good ? '▲ ' : '▼ '}${cc(Math.abs(d))}
            <span class="visually-hidden">${t(locale, good ? 'ev.deltaEvLess' : 'ev.deltaEvMore')}</span>
        </td>`;
    }

    const sub = (text) => html`<div class="muted" style="font-size:var(--fs-xs)">${text}</div>`;

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.ev" />
        <div class="page-head"><h1>${t(locale, 'nav.ev')}</h1><p class="muted">${t(locale, 'ev.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale,'howto.ev1'), t(locale,'howto.ev2'), t(locale,'howto.ev3')]} />
        <div class="card">
            <div class="smallcaps">${t(locale, 'ev.groupShared')}</div>
            <div class="entry-grid" style="--cols:3; margin-top:8px">
                ${field(['own_years', 'ev.ownYears'])}
                ${field(['km_per_month', 'ev.kmMonth'])}
                <label>${t(locale, 'ev.province')}
                    <select value=${form.province} onChange=${e => setProvince(e.target.value)}>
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
                    </div>
                    ${taxDetails('ev')}
                </fieldset>
            </div>
            <p class="muted" style="font-size:var(--fs-sm); margin:8px 0 0">${t(locale, 'ev.resaleHint')}</p>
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
                <div class="amount" style=${`font-size:var(--fs-lg); color:${v.tone}`}>${v.text}</div>
                <div style="font-size:var(--fs-sm); margin-top:4px">${t(locale, hasResale ? 'ev.totalsNet' : 'ev.totals', { years: horizonYears, ice: cc(result.net_ice), ev: cc(result.net_ev) })}</div>
                <div style="font-size:var(--fs-sm); margin-top:4px">${v.cross} <${InfoTip} locale=${locale} tipKey="glossary.evBreakEven" /></div>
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
                <div class="ledger-table-wrap ev-table" style="margin-top:8px"><table>
                    <caption class="visually-hidden">${t(locale, 'ev.breakdownTitle', { years: horizonYears })}</caption>
                    <thead><tr>
                        <th scope="col">${t(locale, 'ev.colCost')}</th>
                        <th scope="col" class="num">${t(locale, 'ev.chartIce')}</th>
                        <th scope="col" class="num">${t(locale, 'ev.chartEv')}</th>
                        <th scope="col" class="num">${t(locale, 'ev.colDelta')}</th>
                    </tr></thead>
                    <tbody>
                        ${rows.map(([key, ice, ev, mIce, mEv, perYear, share]) => html`<tr>
                            <th scope="row" style="background:none; text-transform:none; letter-spacing:0; font-size:var(--fs-base); color:var(--ink); font-weight:500">${t(locale, key)}</th>
                            <td class="num" title=${money(ice)}>${cc(ice)}${mIce != null && sub(`${cc(mIce)}${t(locale, 'ev.perMonth')}`)}${perYear && sub(`${cc(perYear[0])}${t(locale, 'ev.perYear')}`)}${share && sub(t(locale, 'ev.ofPrice', { pct: formatPercentShort(share[0], locale, 1) }))}</td>
                            <td class="num" title=${money(ev)}>${cc(ev)}${mEv != null && sub(`${cc(mEv)}${t(locale, 'ev.perMonth')}`)}${perYear && sub(`${cc(perYear[1])}${t(locale, 'ev.perYear')}`)}${share && sub(t(locale, 'ev.ofPrice', { pct: formatPercentShort(share[1], locale, 1) }))}</td>
                            ${deltaCell(ice, ev)}
                        </tr>`)}
                        <tr>
                            <th scope="row" style="background:none; text-transform:none; letter-spacing:0; font-size:var(--fs-base); color:var(--ink); font-weight:700">${t(locale, hasResale ? 'ev.rowNet' : 'ev.rowTotal', { years: horizonYears })}</th>
                            <td class="num" style="font-weight:700" title=${money(result.net_ice)}>${cc(result.net_ice)}</td>
                            <td class="num" style="font-weight:700" title=${money(result.net_ev)}>${cc(result.net_ev)}</td>
                            ${deltaCell(result.net_ice, result.net_ev)}
                        </tr>
                    </tbody>
                </table></div>
                <p class="muted" style="font-size:var(--fs-xs); margin:8px 0 0">${t(locale, 'ev.deltaLegend')}</p>
                <ul class="muted" style="font-size:var(--fs-sm); margin:8px 0 0; padding-left:18px">
                    <li>${taxWorking(result.tax_ice, 'ev.chartIce')}</li>
                    <li>${taxWorking(result.tax_ev, 'ev.chartEv')}</li>
                </ul>
            </div>
            <${EvChart} cumulative=${result.cumulative} crossMonth=${crossMonth} net=${hasResale ? { ice: result.net_ice, ev: result.net_ev } : null} settings=${settings} />
        </div>`}
        <${RelatedCalcs} current="ev" settings=${settings} />
    </div>`;
}
