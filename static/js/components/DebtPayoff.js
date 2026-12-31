import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { debtPayoffComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, monthLabel, errorMessage } from '../utils.js';
import { fieldError } from '../validate.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { DebtChart } from './DebtChart.js';
import { ResultStatus } from './ResultStatus.js';

const BLANK_DEBT = { name: '', balance: '', annual_rate: '', rate_kind: 'effective', tenor_months: '', min_payment: '' };

const DEFAULT_DEBTS = [
    { name: 'Paylater', balance: 12000000, annual_rate: 36, rate_kind: 'effective', tenor_months: 12, min_payment: 1000000 },
    { name: 'Motor', balance: 20000000, annual_rate: 8, rate_kind: 'flat', tenor_months: 24, min_payment: 0 },
];

const DEFAULT_EXTRA = 1000000;

export function DebtPayoff({ settings }) {
    const locale = settings.locale;
    const currency = settings.currency;
    const [debts, setDebts] = useState(DEFAULT_DEBTS.map(d => ({ ...d })));
    const [extra, setExtra] = useState(DEFAULT_EXTRA);
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [calculatedInputs, setCalculatedInputs] = useState(null);

    useEffect(() => {
        const shared = readSharedState();
        if (shared && shared.inputs) onCompare(shared.inputs);
    }, []);

    function setDebt(i, key, value) {
        setDebts(debts.map((d, j) => (j === i ? { ...d, [key]: value } : d)));
    }

    function addDebt() {
        if (debts.length < 12) setDebts([...debts, { ...BLANK_DEBT }]);
    }

    function removeDebt(i) {
        if (debts.length > 1) setDebts(debts.filter((_, j) => j !== i));
    }

    /** Per-debt checks mirroring src/calc/debt.rs, named "Utang N: field". */
    function debtError(ds, ex) {
        if (!ds.length || ds.length > 12) return t(locale, 'validate.debtCount');
        for (let i = 0; i < ds.length; i++) {
            const d = ds[i];
            const tag = t(locale, 'debt.debtN', { n: i + 1 });
            const name = String(d.name || '').trim();
            if (!name || name.length > 64) return t(locale, 'validate.debtName', { debt: tag });
            const rules = [
                { key: 'balance', text: `${tag}: ${t(locale, 'debt.balance')}`, min: 0, gt: true },
                { key: 'annual_rate', text: `${tag}: ${t(locale, 'debt.annualRate')}`, min: 0, max: 100 },
            ];
            if (d.rate_kind === 'flat') {
                rules.push({ key: 'tenor_months', text: `${tag}: ${t(locale, 'debt.tenorMonths')}`, min: 1, max: 360, int: true });
            }
            const bad = fieldError(d, rules, locale);
            if (bad) return bad;
            if (d.rate_kind !== 'flat') {
                // The minimum must beat the first month's interest or the debt never shrinks.
                const interest = Number(d.balance) * Number(d.annual_rate) / 100 / 12;
                if (!(Number(d.min_payment) > interest)) {
                    return t(locale, 'validate.debtMin', { debt: tag, amount: formatCurrency(interest, locale, currency) });
                }
            }
        }
        return fieldError({ extra: ex }, [{ key: 'extra', label: 'debt.extraPayment', min: 0, optional: true }], locale);
    }

    async function onCompare(inputsOverride) {
        // Malformed share links may carry nulls or non-objects; keep only real rows.
        const ds = (inputsOverride?.debts || debts).filter(d => d && typeof d === 'object').map(d => ({ ...BLANK_DEBT, ...d }));
        const ex = inputsOverride?.extra_payment ?? extra;
        // Show shared inputs even when they fail validation.
        if (inputsOverride) { setDebts(ds.length ? ds : [{ ...BLANK_DEBT }]); setExtra(ex); }
        const invalid = debtError(ds, ex);
        if (invalid) { setError(invalid); return; }
        setLoading(true); setError('');
        try {
            const payloadDebts = ds.map(d => ({
                name: String(d.name || '').trim(),
                balance: Number(d.balance),
                annual_rate: Number(d.annual_rate) / 100,
                rate_kind: d.rate_kind === 'flat' ? 'flat' : 'effective',
                tenor_months: Number(d.tenor_months) || 0,
                min_payment: Number(d.min_payment) || 0,
            }));
            const payload = { debts: payloadDebts, extra_payment: Number(ex) || 0 };
            const data = await debtPayoffComparison(payload);
            data.calculatedAt = new Date().toISOString();
            setResult(data);
            setCalculatedInputs(JSON.stringify({ debts: ds, extra_payment: ex }));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) { setError(errorMessage(e, locale)); }
        finally { setLoading(false); }
    }

    function verdict() {
        if (!result) return null;
        const saved = result.interest_saved_avalanche;
        const months = result.months_saved_avalanche;
        if (saved <= 0 && months <= 0) {
            // A tie is neutral information, not a warning.
            return { tone: 'var(--ink)', border: 'var(--hairline-strong)', text: t(locale, 'debt.verdictTie'), sub: t(locale, 'debt.method') };
        }
        // Name only the gains that exist: never "0 bulan" or "-2 bulan".
        const amount = formatCompactCurrency(saved, locale, currency);
        const key = saved > 0 && months > 0 ? 'debt.verdictSave'
            : saved > 0 ? 'debt.verdictSaveAmount' : 'debt.verdictSaveMonths';
        return {
            tone: 'var(--success)',
            text: t(locale, key, { amount, months }),
            sub: t(locale, 'debt.method'),
        };
    }

    const stale = !!result && calculatedInputs !== JSON.stringify({ debts, extra_payment: extra });

    const cc = (value) => formatCompactCurrency(value, locale, currency);
    const full = (value) => formatCurrency(value, locale, currency);
    const v = verdict();

    function planCards(plan, color) {
        return html`<div class="card">
            <div class="smallcaps" style=${`color:${color}`}>${t(locale, plan.strategy === 'avalanche' ? 'debt.avalanche' : 'debt.snowball')}</div>
            <div class="amount" style="font-size:var(--fs-md)">${t(locale, 'debt.monthsFree', { months: plan.total_months })}</div>
            <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'debt.planInterest')} <span class="num" title=${full(plan.total_interest)}>${cc(plan.total_interest)}</span> · ${t(locale, 'debt.firstWin', { month: plan.first_win_month })}</div>
            <div style="display:grid; gap:4px; margin-top:8px; font-size:var(--fs-sm)">
                ${plan.debts.map(d => html`<div style="display:flex; justify-content:space-between; gap:8px"><span>${d.name}</span><span class="num">${monthLabel(d.payoff_month, locale)} · <span title=${full(d.interest_paid)}>${cc(d.interest_paid)}</span></span></div>`)}
            </div>
        </div>`;
    }

    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.debtPayoff" />
        <div class="page-head"><h1>${t(locale, 'nav.debtPayoff')}</h1><p class="muted">${t(locale, 'debt.subtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale, 'howto.debt1'), t(locale, 'howto.debt2'), t(locale, 'howto.debt3')]} />
        <div class="card">
            ${debts.map((d, i) => html`<div class="deposit-row">
                <div class="deposit-row__head">
                    <strong style="font-size:var(--fs-sm)">${t(locale, 'debt.debtN', { n: i + 1 })}</strong>
                    ${debts.length > 1 && html`<button type="button" class="btn-ghost btn-sm" onClick=${() => removeDebt(i)}>${t(locale, 'common.remove')}</button>`}
                </div>
                <div class="entry-grid" style="--cols:3">
                    <label>${t(locale, 'debt.debtName')}
                        <input type="text" maxlength="64" value=${d.name} onInput=${e => setDebt(i, 'name', e.target.value)} placeholder=${t(locale, 'debt.debtNamePh')} />
                    </label>
                    <label>${t(locale, 'debt.balance')}
                        <${AmountInput} locale=${locale} value=${d.balance} onInput=${e => setDebt(i, 'balance', e.target.value)} />
                    </label>
                    <label>${t(locale, 'debt.annualRate')}
                        <input type="number" min="0" max="100" step="any" value=${d.annual_rate} onInput=${e => setDebt(i, 'annual_rate', e.target.value)} />
                    </label>
                    <label>${t(locale, 'debt.rateKind')}
                        <select value=${d.rate_kind} onChange=${e => setDebt(i, 'rate_kind', e.target.value)}>
                            <option value="effective">${t(locale, 'debt.kindEffective')}</option>
                            <option value="flat">${t(locale, 'debt.kindFlat')}</option>
                        </select>
                    </label>
                    ${d.rate_kind === 'flat'
                        ? html`<label>${t(locale, 'debt.tenorMonths')}
                            <input type="number" min="1" max="360" value=${d.tenor_months} onInput=${e => setDebt(i, 'tenor_months', e.target.value)} />
                        </label>`
                        : html`<label>${t(locale, 'debt.minPayment')}
                            <${AmountInput} locale=${locale} value=${d.min_payment} onInput=${e => setDebt(i, 'min_payment', e.target.value)} />
                        </label>`}
                </div>
            </div>`)}
            <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap">
                ${debts.length < 12 && html`<button type="button" class="btn-ghost btn-sm" onClick=${addDebt}>${t(locale, 'common.addRow')}</button>`}
            </div>
            <div class="entry-grid" style="--cols:3; margin-top:8px">
                <label>${t(locale, 'debt.extraPayment')}
                    <${AmountInput} locale=${locale} value=${extra} onInput=${e => setExtra(e.target.value)} />
                </label>
            </div>
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
                <button onClick=${() => onCompare()} disabled=${loading}>${loading ? t(locale, 'debt.comparing') : t(locale, 'debt.compare')}</button>
                <${ShareLink} route="debt-payoff" state=${{ inputs: { debts, extra_payment: extra, rates_pct: 1 } }} locale=${locale} />
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
        </div>
        ${result && html`<div data-results class="results-anchor" aria-labelledby="results-heading">
            <h2 id="results-heading" class="results-heading" tabindex="-1">${t(locale, 'results.title')}</h2>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${v && html`<div class="card" style=${`border-left:4px solid ${v.border || v.tone}`}>
                <div class="amount" style=${`font-size:var(--fs-lg); color:${v.tone}`}>${v.text}</div>
                <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${v.sub}</div>
            </div>`}
            <div class="summary-cards">
                ${planCards(result.avalanche, 'var(--chart-blue)')}
                ${planCards(result.snowball, 'var(--chart-orange)')}
            </div>
            <${DebtChart} avalanche=${result.avalanche.schedule} snowball=${result.snowball.schedule} settings=${settings} />
        </div>`}
        <${RelatedCalcs} current="debt-payoff" settings=${settings} />
    </div>`;
}
