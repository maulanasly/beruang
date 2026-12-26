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

// Inputs grouped by what the user has to look up: sticker prices, then
// usage and energy, then recurring service and tax (one source: the
// workshop invoice and the STNK notice).
const GROUPS = [
    ['ev.groupPrice', [
        ['price_ice', 'ev.priceIce'],
        ['price_ev', 'ev.priceEv'],
    ]],
    ['ev.groupUsage', [
        ['km_per_month', 'ev.kmMonth'],
        ['fuel_price_per_liter', 'ev.fuelPrice'],
        ['fuel_km_per_liter', 'ev.fuelEff'],
        ['electricity_price_per_kwh', 'ev.elecPrice'],
        ['ev_kwh_per_100km', 'ev.evUse'],
    ]],
    ['ev.groupUpkeep', [
        ['service_ice_per_month', 'ev.serviceIce'],
        ['service_ev_per_month', 'ev.serviceEv'],
        ['tax_ice_per_year', 'ev.taxIce'],
        ['tax_ev_per_year', 'ev.taxEv'],
        ['five_year_fee_ice', 'ev.fiveYearIce'],
        ['five_year_fee_ev', 'ev.fiveYearEv'],
    ]],
];
const FIELDS = GROUPS.flatMap(([, fields]) => fields);
// Zero here is meaningless (division by zero, or a free tank of petrol).
const POSITIVE = ['fuel_price_per_liter', 'fuel_km_per_liter', 'ev_kwh_per_100km'];

const DEFAULTS = {
    price_ice: 250000000, price_ev: 300000000, km_per_month: 1500,
    fuel_price_per_liter: 10000, fuel_km_per_liter: 12,
    electricity_price_per_kwh: 1444, ev_kwh_per_100km: 15,
    service_ice_per_month: 500000, service_ev_per_month: 200000,
    tax_ice_per_year: 4000000, tax_ev_per_year: 500000,
    five_year_fee_ice: 300000, five_year_fee_ev: 300000,
};

const NO_TAX = { tax_ice_per_year: 0, tax_ev_per_year: 0, five_year_fee_ice: 0, five_year_fee_ev: 0 };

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
        // Links made before tax support lack the tax fields; treat them as 0
        // (not today's defaults) so the link reproduces its original result.
        if (shared && shared.inputs) onCompare({ ...DEFAULTS, ...NO_TAX, ...shared.inputs });
    }, []);

    function set(key, value) {
        setForm({ ...form, [key]: value });
    }

    function validate(payload) {
        for (const [key, labelKey] of FIELDS) {
            const v = payload[key];
            const field = t(locale, labelKey);
            if (!Number.isFinite(v) || v < 0) return t(locale, 'ev.errNonNegative', { field });
            if (POSITIVE.includes(key) && v <= 0) return t(locale, 'ev.errPositive', { field });
        }
        return '';
    }

    async function onCompare(inputsOverride) {
        const inputs = inputsOverride || form;
        const payload = Object.fromEntries(FIELDS.map(([key]) => [key, Number(inputs[key])]));
        const invalid = validate(payload);
        if (invalid) { setError(invalid); return; }
        setLoading(true); setError('');
        try {
            const data = await evComparison(payload);
            data.calculatedAt = new Date().toISOString();
            setResult(data);
            setCalculatedInputs(JSON.stringify(inputs));
            if (inputsOverride) setForm(inputs);
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) {
            setError(e.status === 422 ? t(locale, 'ev.errRejected') : e.message);
        } finally { setLoading(false); }
    }

    const money = (v) => formatCurrency(v, locale, currency);
    const years = (months) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(months / 12);

    function verdict() {
        if (!result) return null;
        const months = result.break_even_months;
        const horizonYears = Math.round(result.horizon_months / 12);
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

    const v = verdict();
    const avgSaving = result ? result.monthly_ice_avg - result.monthly_ev_avg : 0;
    const maxBar = result ? Math.max(result.monthly_ice_avg, result.monthly_ev_avg, 1) : 1;
    const stale = !!result && calculatedInputs !== JSON.stringify(form);
    const crossMonth = result && (result.outcome === 'ev_pays_back' || result.outcome === 'ice_catches_up') ? result.break_even_months : null;

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.ev" />
        <div class="page-head"><h1>${t(locale, 'home.evTitle')}</h1><p class="muted">${t(locale, 'ev.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale,'howto.ev1'), t(locale,'howto.ev2'), t(locale,'howto.ev3')]} />
        <div class="card">
            ${GROUPS.map(([titleKey, fields], gi) => html`<div style=${gi ? 'margin-top:16px' : ''}>
                <div class="smallcaps">${t(locale, titleKey)}</div>
                <div class="entry-grid" style="--cols:3; margin-top:8px">
                    ${fields.map(([key, labelKey]) => html`<label>${t(locale, labelKey)}
                        <${AmountInput} locale=${locale} value=${form[key]} onInput=${e=>set(key, e.target.value)} />
                    </label>`)}
                </div>
            </div>`)}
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
                <div style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'ev.totals', { years: Math.round(result.horizon_months / 12), ice: money(result.total_ice), ev: money(result.total_ev) })}</div>
                <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'ev.method')}</div>
            </div>
            <div class="summary-cards">
                <div class="card"><div class="smallcaps">${t(locale, 'ev.monthlyIce')}</div><div class="amount">${money(result.monthly_ice_avg)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'ev.monthlyEv')}</div><div class="amount">${money(result.monthly_ev_avg)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, avgSaving >= 0 ? 'ev.saving' : 'ev.extraCost')}</div><div class="amount" style="color:${avgSaving >= 0 ? 'var(--success)' : 'var(--danger)'}">${avgSaving >= 0 ? '▲ ' : '▼ '}${money(Math.abs(avgSaving))}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, result.upfront_delta >= 0 ? 'ev.upfront' : 'ev.upfrontCheaper')}</div><div class="amount" style="font-size:var(--fs-md)">${money(Math.abs(result.upfront_delta))}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, result.yearly_tax_delta >= 0 ? 'ev.taxSaving' : 'ev.taxExtra')}</div><div class="amount" style="font-size:var(--fs-md)">${money(Math.abs(result.yearly_tax_delta))}</div></div>
            </div>
            <div class="card">
                <div class="smallcaps">${t(locale, 'ev.barsTitle')}</div>
                <div style="display:grid; gap:8px; margin-top:8px">
                    ${[[t(locale, 'ev.monthlyIce'), result.monthly_ice_avg, 'var(--chart-orange)'], [t(locale, 'ev.monthlyEv'), result.monthly_ev_avg, 'var(--chart-blue)']].map(([label, value, color]) => html`<div>
                        <div style="display:flex; justify-content:space-between; font-size:var(--fs-sm)"><span>${label}</span><span class="num">${money(value)}</span></div>
                        <div style="height:10px; border-radius:999px; background:var(--chart-track); overflow:hidden"><div style="height:100%; width:${(100 * value / maxBar).toFixed(1)}%; background:${color}"></div></div>
                    </div>`)}
                </div>
            </div>
            <${EvChart} cumulative=${result.cumulative} crossMonth=${crossMonth} settings=${settings} />
        </div>`}
        <${RelatedCalcs} current="ev" settings=${settings} />
    </div>`;
}
