import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { debtPayoffComparison } from '../api.js';
import { formatCurrency, formatCompactCurrency, formatPercentShort, errorMessage } from '../utils.js';
import { fieldError } from '../validate.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink } from '../share.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { DebtChart } from './DebtChart.js';
import { ResultStatus } from './ResultStatus.js';

// rate_kind: 'effective' (card, paylater), 'installment' (running loan with a
// fixed installment; min_payment holds the installment, tenor_months the
// months left) or 'flat' (a quote on a new loan, kept for older links).
const BLANK_DEBT = { name: '', balance: '', annual_rate: '', rate_kind: 'effective', tenor_months: '', min_payment: '', accepts_extra: true };
const KINDS = [['effective', 'debt.kindEffective'], ['installment', 'debt.kindInstallment'], ['flat', 'debt.kindFlat']];

// The highest rate is not the smallest balance, so the strategies differ.
function defaultsFor(currency, locale) {
    const usd = currency === 'USD';
    const row = (key, rest) => ({ ...BLANK_DEBT, name: t(locale, key), ...rest });
    return {
        debts: [
            row('debt.samplePaylater', { balance: usd ? 1200 : 12000000, annual_rate: 36, min_payment: usd ? 100 : 1000000 }),
            row('debt.sampleCard', { balance: usd ? 800 : 8000000, annual_rate: 21, min_payment: usd ? 40 : 400000 }),
            row('debt.sampleVehicle', { balance: usd ? 7500 : 14750000, rate_kind: 'installment', tenor_months: 17, min_payment: usd ? 480 : 967000, accepts_extra: false }),
        ],
        extra_payment: usd ? 100 : 1000000,
    };
}

export function DebtPayoff({ settings }) {
    const locale = settings.locale;
    const currency = settings.currency;
    const [initial] = useState(() => defaultsFor(currency, locale));
    const [debts, setDebts] = useState(initial.debts);
    const [extra, setExtra] = useState(initial.extra_payment);
    const example = useRef(JSON.stringify(initial));
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [calculatedInputs, setCalculatedInputs] = useState(null);

    // Switching currency or language swaps the example, never edited rows.
    useEffect(() => {
        const next = defaultsFor(currency, locale);
        if (JSON.stringify({ debts, extra_payment: extra }) === example.current) {
            setDebts(next.debts); setExtra(next.extra_payment);
        }
        example.current = JSON.stringify(next);
    }, [currency, locale]);

    // Runs after the swap above, which would otherwise replace shared rows.
    useEffect(() => {
        const shared = readSharedState();
        if (shared && shared.inputs) onCompare(shared.inputs);
    }, []);

    // Leasing contracts often refuse or charge for extra payments, so fixed
    // installments start closed to them.
    function setKind(i, kind) {
        setDebts(debts.map((d, j) => (j === i ? { ...d, rate_kind: kind, accepts_extra: kind === 'effective' } : d)));
    }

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
                { key: 'balance', text: `${tag}: ${t(locale, d.rate_kind === 'effective' ? 'debt.balance' : 'debt.principalLeft')}`, min: 0, gt: true },
            ];
            if (d.rate_kind !== 'installment') rules.push({ key: 'annual_rate', text: `${tag}: ${t(locale, 'debt.annualRate')}`, min: 0, max: 100 });
            else rules.push({ key: 'min_payment', text: `${tag}: ${t(locale, 'debt.installment')}`, min: 0, gt: true });
            if (d.rate_kind !== 'effective') {
                rules.push({ key: 'tenor_months', text: `${tag}: ${t(locale, d.rate_kind === 'flat' ? 'debt.tenorMonths' : 'debt.monthsLeft')}`, min: 1, max: 360, int: true });
            }
            const bad = fieldError(d, rules, locale);
            if (bad) return bad;
            if (d.rate_kind === 'installment' && Number(d.min_payment) * Number(d.tenor_months) < Number(d.balance)) {
                return t(locale, 'validate.debtInstallment', { debt: tag, total: formatCurrency(Number(d.min_payment) * Number(d.tenor_months), locale, currency) });
            }
            if (d.rate_kind === 'effective') {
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
        const ds = (inputsOverride?.debts || debts).filter(d => d && typeof d === 'object').map(d => ({
            ...BLANK_DEBT, ...d,
            rate_kind: KINDS.some(([k]) => k === d.rate_kind) ? d.rate_kind : 'effective',
            accepts_extra: d.accepts_extra !== false,
        }));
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
                annual_rate: (Number(d.annual_rate) || 0) / 100,
                rate_kind: d.rate_kind,
                accepts_extra: d.accepts_extra,
                tenor_months: Number(d.tenor_months) || 0,
                min_payment: Number(d.min_payment) || 0,
            }));
            const payload = { debts: payloadDebts, extra_payment: Number(ex) || 0 };
            const data = await debtPayoffComparison(payload);
            data.calculatedAt = new Date().toISOString();
            data.extra = payload.extra_payment;
            data.kinds = payloadDebts.map(d => d.rate_kind);
            setResult(data);
            setCalculatedInputs(JSON.stringify({ debts: ds, extra_payment: ex }));
            requestAnimationFrame(() => { document.querySelector('[data-results]')?.scrollIntoView(); document.getElementById('results-heading')?.focus({ preventScroll: true }); });
        } catch (e) { setError(errorMessage(e, locale)); }
        finally { setLoading(false); }
    }

    // Same rupiah result either way; under Rp 1 is rounding.
    const savedByAvalanche = result ? result.interest_saved_avalanche : 0;
    const best = result ? (savedByAvalanche < -1 ? result.snowball : result.avalanche) : null;
    const sameOrder = !!result && result.avalanche.focus_order.join() === result.snowball.focus_order.join();

    // What the plan gains over only paying the regular installments.
    function verdict() {
        if (!result) return null;
        const base = result.minimum_only;
        const vars = { months: best.total_months };
        if (!base) return { tone: 'var(--success)', text: t(locale, 'debt.monthsFree', vars), sub: t(locale, 'debt.neverAlone') };
        const sooner = base.total_months - best.total_months;
        const saved = base.total_interest - best.total_interest;
        if (sooner <= 0 && saved < 1) {
            const stuck = result.extra > 0 && !best.focus_order.length;
            return {
                tone: 'var(--ink)', border: 'var(--hairline-strong)', text: t(locale, 'debt.monthsFree', vars),
                sub: t(locale, stuck ? 'debt.extraUnused' : 'debt.addExtra'),
            };
        }
        const gain = { sooner, amount: cc(saved) };
        return {
            tone: 'var(--success)',
            text: t(locale, sooner > 0 ? 'debt.gainBoth' : 'debt.gainInterest', gain),
            sub: t(locale, sooner > 0 ? 'debt.gainSub' : 'debt.gainSubSame', { ...vars, base: base.total_months }),
        };
    }

    function strategyLine() {
        if (!result || best.focus_order.length < 2) return null;
        if (sameOrder) return t(locale, 'debt.sameOrder');
        if (Math.abs(savedByAvalanche) <= 1) return t(locale, 'debt.verdictTie');
        return t(locale, savedByAvalanche > 0 ? 'debt.avalancheWins' : 'debt.snowballWins', { amount: cc(Math.abs(savedByAvalanche)) });
    }

    const stale = !!result && calculatedInputs !== JSON.stringify({ debts, extra_payment: extra });

    const cc = (value) => formatCompactCurrency(value, locale, currency);
    const full = (value) => formatCurrency(value, locale, currency);
    const v = verdict();

    const line = strategyLine();
    const first = best?.focus_order.length ? best.debts[best.focus_order[0]].name : null;
    const feeNote = !!result && best.debts.some((d, i) => result.kinds[i] !== 'effective' && d.accepts_extra);

    // Debts in the order extra money goes out, then those that only get
    // their regular installment.
    function planCard(plan, title, color) {
        const row = (d, i) => html`<li><span>${d.name}${result.kinds[i] !== 'effective' ? html` <span class="muted">(${t(locale, 'debt.effectiveRate', { rate: formatPercentShort(d.annual_rate, locale, 1) })})</span>` : ''}</span>
            <span class="muted">${t(locale, 'debt.paidOff', { month: d.payoff_month })} · <span title=${full(d.interest_paid)}>${t(locale, 'debt.interestShort', { amount: cc(d.interest_paid) })}</span></span></li>`;
        const rest = plan.debts.map((_, i) => i).filter((i) => !plan.focus_order.includes(i));
        return html`<div class="card">
            <h3 class="smallcaps card-title" style=${color ? `color:${color}` : null}>${title}</h3>
            <div class="amount" style="font-size:var(--fs-md)">${t(locale, 'debt.monthsFree', { months: plan.total_months })}</div>
            <div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'debt.planInterest')} <span class="num" title=${full(plan.total_interest)}>${cc(plan.total_interest)}</span></div>
            ${plan.focus_order.length > 0 && html`<ol class="debt-order">${plan.focus_order.map((i) => row(plan.debts[i], i))}</ol>`}
            ${rest.length > 0 && html`<div class="muted card-note">${t(locale, 'debt.regularOnly')}</div><ul class="debt-order">${rest.map((i) => row(plan.debts[i], i))}</ul>`}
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
                <div class="entry-grid debt-grid">
                    <label>${t(locale, 'debt.debtName')}
                        <input type="text" maxlength="64" value=${d.name} onInput=${e => setDebt(i, 'name', e.target.value)} placeholder=${t(locale, 'debt.debtNamePh')} />
                    </label>
                    <label>${t(locale, 'debt.rateKind')}
                        <select value=${d.rate_kind} onChange=${e => setKind(i, e.target.value)}>
                            ${KINDS.filter(([kind]) => kind !== 'flat' || d.rate_kind === 'flat').map(([kind, label]) => html`<option value=${kind}>${t(locale, label)}</option>`)}
                        </select>
                    </label>
                    <label>${t(locale, d.rate_kind === 'effective' ? 'debt.balance' : 'debt.principalLeft')}
                        <${AmountInput} locale=${locale} value=${d.balance} onInput=${e => setDebt(i, 'balance', e.target.value)} />
                    </label>
                    ${d.rate_kind !== 'installment' && html`<label>${t(locale, 'debt.annualRate')}
                        <input type="number" min="0" max="100" step="any" value=${d.annual_rate} onInput=${e => setDebt(i, 'annual_rate', e.target.value)} />
                    </label>`}
                    ${d.rate_kind !== 'flat' && html`<label>${t(locale, d.rate_kind === 'installment' ? 'debt.installment' : 'debt.minPayment')}
                        <${AmountInput} locale=${locale} value=${d.min_payment} onInput=${e => setDebt(i, 'min_payment', e.target.value)} />
                    </label>`}
                    ${d.rate_kind !== 'effective' && html`<label>${t(locale, d.rate_kind === 'flat' ? 'debt.tenorMonths' : 'debt.monthsLeft')}
                        <input type="number" min="1" max="360" value=${d.tenor_months} onInput=${e => setDebt(i, 'tenor_months', e.target.value)} />
                    </label>`}
                    <label>${t(locale, 'debt.acceptsExtra')}
                        <select value=${d.accepts_extra ? 'yes' : 'no'} onChange=${e => setDebt(i, 'accepts_extra', e.target.value === 'yes')}>
                            <option value="yes">${t(locale, 'debt.yes')}</option>
                            <option value="no">${t(locale, 'debt.no')}</option>
                        </select>
                    </label>
                </div>
            </div>`)}
            <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap">
                ${debts.length < 12 && html`<button type="button" class="btn-ghost btn-sm" onClick=${addDebt}>${t(locale, 'debt.addDebt')}</button>`}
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
                <div style="font-size:var(--fs-sm); margin-top:4px">${v.sub}</div>
                ${first && result.extra > 0 && html`<div style="font-size:var(--fs-sm); margin-top:4px">${t(locale, 'debt.focusFirst')} <strong>${first}</strong></div>`}
                ${line && html`<div class="muted" style="font-size:var(--fs-sm); margin-top:4px">${line}</div>`}
            </div>`}
            ${sameOrder ? planCard(best, t(locale, 'debt.yourPlan')) : html`<div class="summary-cards">
                ${planCard(result.avalanche, t(locale, 'debt.avalanche'), 'var(--chart-blue)')}
                ${planCard(result.snowball, t(locale, 'debt.snowball'), 'var(--chart-orange)')}
            </div>`}
            <${DebtChart} avalanche=${result.avalanche.schedule} snowball=${sameOrder ? null : result.snowball.schedule} minimum=${result.minimum_only?.schedule} settings=${settings} />
            <p class="muted card-note">${t(locale, 'debt.method')}${feeNote ? ` ${t(locale, 'debt.feeNote')}` : ''}</p>
        </div>`}
        <${RelatedCalcs} current="debt-payoff" settings=${settings} />
    </div>`;
}
