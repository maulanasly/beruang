import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { loadLedgers, saveLedgers, saveEntries, SAMPLE_TD } from '../store.js';
import { calculateReturns } from '../api.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink, normalizeLedgerEntries, calcSnapshot } from '../share.js';
import { LedgerTable } from './AssetForm.js';
import { LedgerIo } from './LedgerIo.js';
import { MomentumKpi } from './MomentumKpi.js';
import { AssetChart } from './AssetChart.js';
import { MaturityPanel } from './MaturityPanel.js';
import { DepositSchedule } from './DepositSchedule.js';
import { DepositInterest } from './DepositInterest.js';
import { formatCurrency, formatPercent, errorMessage, todayIso, formatDate } from '../utils.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { InfoTip } from './InfoTip.js';
import { ResultsSection, ResultStatus } from './ResultStatus.js';
import { useSharedView, SharedBanner } from './SharedView.js';
import { useUndo, UndoBar } from './Undo.js';

function addMonths(dateString, months) {
    if (!dateString) return '';
    const [year, month, day] = String(dateString).split('-').map(Number);
    const total = year * 12 + (month - 1) + Number(months);
    const y = Math.floor(total / 12), m = (total % 12) + 1;
    // Clamp to month-end (Jan 31 + 1mo → Feb 28/29, never Feb 31).
    const lastDay = new Date(y, m, 0).getDate();
    const pad = (n) => String(n).padStart(2, '0');
    return `${y}-${pad(m)}-${pad(Math.min(day, lastDay))}`;
}

/** Is this row's maturity date still the derived one (start + term)?
 *  Explicit flag wins; rows saved before the flag existed count as auto
 *  when their date matches the derivation (or is empty). */
function maturityIsAuto(row) {
    if (typeof row.maturity_auto === 'boolean') return row.maturity_auto;
    return !row.maturity_date || row.maturity_date === addMonths(row.date, Number(row.term_months) || 12);
}

export function TermDeposits({ settings }) {
    const [td, setTd] = useState(()=> loadLedgers()['term-deposits']);
    const [entries, setEntries] = useState(()=> loadLedgers()['term-deposits'].entries);
    const [apy, setApy] = useState(()=> loadLedgers()['term-deposits'].apy);
    // The APY field keeps its own text: re-formatting a controlled value on
    // every keystroke turned a cleared field into "0.00" and fought typing.
    const apyPct = (v) => String(+(Number(v || 0) * 100).toFixed(4));
    const [apyText, setApyText] = useState(() => apyPct(apy));
    useEffect(() => {
        // Sync only when the rate changed elsewhere (sample, import, restore).
        if (Number(apyText.replace(',', '.')) / 100 !== Number(apy)) setApyText(apyPct(apy));
    }, [apy]);
    const apyNum = Number(apyText.replace(',', '.'));
    const apyInvalid = apyText.trim() === '' || !Number.isFinite(apyNum) || apyNum < 0 || apyNum > 100;
    const [result, setResult] = useState(()=> loadLedgers().results['term-deposits']);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const sv = useSharedView();
    const undo = useUndo();

    // Shared view never writes the visitor's own ledger.
    function persist(next, rate) {
        if (!sv.isActive()) saveEntries('term-deposits', next, Number(rate));
    }

    /** A matured deposit already rolled over has a row starting on its maturity date. */
    const isRolled = (row) => entries.some(e => e.date === row.maturity_date);

    // One-tap rollover: the matured money is reinvested, not new money, so
    // the new row adds 0 installment. current_value stays the statement
    // total (each row holds the whole balance, not one deposit); the notice
    // asks the user to update it from the bank statement.
    function rollover(row) {
        if (isRolled(row)) return;
        const latest = [...entries].sort((a, b) => String(a.date).localeCompare(String(b.date))).pop();
        const term = Number(row.term_months) || 12;
        const next = [...entries, {
            date: row.maturity_date,
            installment_amount: 0,
            current_value: latest ? latest.current_value : row.maturity_value,
            term_months: term,
            maturity_date: addMonths(row.maturity_date, term),
            maturity_auto: true,
        }];
        setEntries(next);
        persist(next, apy);
        setNotice(t(settings.locale, 'depositMaturity.rolledOver'));
        requestAnimationFrame(() => document.getElementById('td-rows-end')?.scrollIntoView({ block: 'center' }));
    }

    useEffect(()=> {
        const l=loadLedgers(); setEntries(l['term-deposits'].entries); setApy(l['term-deposits'].apy); setResult(l.results['term-deposits']);
        const shared = readSharedState();
        if (shared) { sv.enter(); onCalc(shared.entries, shared.apy); }
    }, []);

    function upd(idx, f, v){
        const next = entries.map((e,i)=> i===idx ? {...e,[f]:v}:e);
        // Maturity follows start + term while it is still the derived date;
        // a hand-typed date sticks until the field is cleared again.
        const row = next[idx] || {};
        if (f === 'maturity_date') {
            next[idx] = v ? { ...row, maturity_auto: false } : { ...row, maturity_date: addMonths(row.date, Number(row.term_months) || 12), maturity_auto: true };
        } else if ((f === 'date' || f === 'term_months') && maturityIsAuto(entries[idx] || {})) {
            if (row.date) next[idx] = { ...row, maturity_date: addMonths(row.date, Number(row.term_months) || 12), maturity_auto: true };
        }
        setEntries(next);
        persist(next, apy);
    }
    function setApySave(v){
        setApy(v);
        persist(entries, v);
    }
    function addRow(){
        const date = todayIso();
        const next = [...entries, { date, installment_amount:1000, current_value:1000, term_months:12, maturity_date:addMonths(date, 12), maturity_auto:true }];
        setEntries(next);
        persist(next, apy);
    }
    function rm(idx){
        const prev = entries;
        const next = entries.filter((_,i)=>i!==idx);
        setEntries(next);
        persist(next, apy);
        undo.offer(t(settings.locale, 'undo.rowRemoved'), () => { setEntries(prev); persist(prev, apy); });
    }
    function loadSample(){
        const next = SAMPLE_TD.entries.map(e => ({ ...e }));
        setEntries(next);
        setApy(SAMPLE_TD.apy);
        persist(next, SAMPLE_TD.apy);
    }
    function saveShared() {
        const l = loadLedgers();
        l['term-deposits'] = { apy: Number(apy), entries };
        l.results['term-deposits'] = result;
        saveLedgers(l);
        sv.leave();
    }
    function backToMine() {
        const l = loadLedgers();
        setEntries(l['term-deposits'].entries); setApy(l['term-deposits'].apy); setResult(l.results['term-deposits']); setError(''); setNotice('');
        sv.leave();
    }
    // Persist imports immediately (navigating away must not lose them)
    // and invalidate the calculated snapshot so the dashboard flags edits.
    // JSON snapshots may carry apy alongside entries, honor it. Importing
    // is an explicit act on the visitor's own ledger.
    function importRows(rows, apyOverride) {
        const before = loadLedgers();
        const prevTd = before['term-deposits'];
        const prevResult = before.results['term-deposits'];
        undo.offer(t(settings.locale, 'undo.imported', { rows: rows.length }), () => {
            const l = loadLedgers();
            l['term-deposits'] = prevTd;
            l.results['term-deposits'] = prevResult;
            saveLedgers(l);
            setEntries(prevTd.entries); setApy(prevTd.apy); setResult(prevResult);
        });
        sv.leave();
        const rate = Number.isFinite(Number(apyOverride)) ? Number(apyOverride) : Number(apy);
        setEntries(rows);
        setApy(rate);
        saveEntries('term-deposits', rows, rate);
        const ledgers = loadLedgers();
        ledgers.results['term-deposits'] = null;
        saveLedgers(ledgers);
    }

    async function onCalc(rowsOverride, apyOverride){
        const rows = rowsOverride || entries;
        const rate = apyOverride ?? apy;
        setLoading(true); setError(''); setNotice('');
        if (apyOverride == null && apyInvalid) {
            setLoading(false);
            setError(t(settings.locale, 'validate.apyRange'));
            return;
        }
        if (!rows.length) {
            setLoading(false);
            setError(t(settings.locale, 'error.atLeastOneRow'));
            return;
        }
        if (rows.some((e) => !e.date)) {
            setLoading(false);
            setError(t(settings.locale, 'error.everyRowDate'));
            return;
        }
        if (!(Number(rate) > 0 && Number(rate) <= 1)) {
            setLoading(false);
            setError(t(settings.locale, 'error.badApy'));
            return;
        }
        if (rows.some((e) => Number(e.installment_amount) < 0 || Number(e.current_value) < 0)) {
            setLoading(false);
            setError(t(settings.locale, 'error.badAmount'));
            return;
        }
        if (rows.some((e) => e.maturity_date && e.maturity_date < e.date)) {
            setLoading(false);
            setError(t(settings.locale, 'error.badMaturity'));
            return;
        }
        try{
            const payload = normalizeLedgerEntries('term-deposits', rows, rate);
            const data = await calculateReturns('term-deposits', payload);
            data.calculatedAt = new Date().toISOString();
            data.calcSnapshot = calcSnapshot('term-deposits', rows, rate);
            setResult(data);
            if (!sv.isActive()) { const l=loadLedgers(); l['term-deposits']={apy:Number(rate), entries:rows}; l.results['term-deposits']=data; saveLedgers(l); }
            if (rowsOverride) setEntries(rowsOverride);
            if (apyOverride !== undefined) setApy(apyOverride);
            requestAnimationFrame(() => {
                document.querySelector('[data-results]')?.scrollIntoView();
                document.getElementById('results-heading')?.focus({ preventScroll: true });
            });
        }catch(e){ setError(errorMessage(e, settings.locale)); } finally{ setLoading(false); }
    }

    const locale = settings.locale;
    const stale = !!result?.calcSnapshot && calcSnapshot('term-deposits', entries, apy) !== result.calcSnapshot;
    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.termDeposits" />
        <div class="page-head"><h1>${t(locale, 'nav.termDeposits')}</h1><p class="muted">${t(locale, 'calc.tdSubtitle')} <${InfoTip} locale=${locale} tipKey="glossary.apy" /> <${InfoTip} locale=${locale} tipKey="glossary.depositMaturity" /></p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale,'howto.td1'), t(locale,'howto.td2'), t(locale,'howto.td3')]} />
        ${sv.active && html`<${SharedBanner} locale=${locale} count=${entries.length} mineCount=${loadLedgers()['term-deposits'].entries.length} onSave=${saveShared} onBack=${backToMine} />`}
        <div class="card">
            <label for="td-apy">${t(locale, 'form.apy')} (${t(locale, 'calc.apyHint')}) <${InfoTip} locale=${locale} tipKey="glossary.apy" />
                <input id="td-apy" type="text" inputmode="decimal" value=${apyText} aria-invalid=${apyInvalid}
                    aria-describedby=${apyInvalid ? 'apy-help apy-error' : 'apy-help'}
                    onInput=${e => {
                        const v = e.target.value;
                        setApyText(v);
                        const n = Number(v.replace(',', '.'));
                        if (v.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 100) setApySave(n / 100);
                    }} />
            </label>
            <p id="apy-help" class="muted" style="font-size:var(--fs-sm); margin:6px 0 0">${t(locale, 'calc.apyAppliesAll')} ${t(locale, 'form.percentExample')}</p>
            ${apyInvalid && html`<p id="apy-error" style="color:var(--danger); font-size:var(--fs-sm); margin:4px 0 0">${t(locale, 'validate.apyRange')}</p>`}
        </div>
        <div class="card">
            ${entries.map((e,idx)=> html`<div class="deposit-row">
                <div class="deposit-row__head"><span class="smallcaps">${t(locale, 'market.row')} ${idx + 1}</span><button class="btn-ghost btn-sm" onClick=${()=>rm(idx)}>${t(locale, 'common.remove')}</button></div>
                <div class="entry-grid" style="--cols:4">
                <label>${t(locale, 'form.date')} <input type="date" value=${e.date} onInput=${ev=>upd(idx,'date',ev.target.value)} /></label>
                <label>${t(locale, 'form.installmentAmount')} <${AmountInput} locale=${locale} value=${e.installment_amount} onInput=${ev=>upd(idx,'installment_amount',ev.target.value)} /></label>
                <label>${t(locale, 'form.currentValue')} <${AmountInput} locale=${locale} value=${e.current_value} onInput=${ev=>upd(idx,'current_value',ev.target.value)} /></label>
                <label for=${`td-term-${idx}`}>${t(locale, 'form.termMonths')} <${InfoTip} locale=${locale} tipKey="glossary.termMonths" /> <input id=${`td-term-${idx}`} type="number" min="1" value=${e.term_months} onInput=${ev=>upd(idx,'term_months',ev.target.value)} /></label>
                </div>
                <details class="maturity-details">
                    <summary>${t(locale, 'form.maturityDate')} <${InfoTip} locale=${locale} tipKey="glossary.maturityDate" />${e.maturity_date ? ` · ${formatDate(e.maturity_date, locale)}` : ''}</summary>
                    <label>${t(locale, 'form.maturityDate')} <input type="date" value=${e.maturity_date||''} placeholder=${t(locale, 'form.maturityAuto')} onInput=${ev=>upd(idx,'maturity_date',ev.target.value)} /></label>
                </details>
            </div>`)}
            <div id="td-rows-end" style="display:flex; gap:8px; flex-wrap:wrap">
                <button class="btn-ghost" onClick=${addRow}>${t(locale, 'common.addRow')}</button>
                ${!entries.length && html`<button class="btn-ghost" onClick=${loadSample}>${t(locale, 'overview.loadDemo')}</button>`}
            </div>
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap; align-items:center">
                <button onClick=${()=>onCalc()} disabled=${loading}>${loading ? t(locale, 'common.calculating') : t(locale, 'common.calculateReturns')}</button>
                <${ShareLink} route="term-deposits" state=${{ entries, apy: Number(apy) || 0 }} locale=${locale} />
                <span class="muted" style="font-size:var(--fs-sm)" title=${t(locale, 'share.autoCalc')}>${t(locale, 'share.rowCount', { count: entries.length })}</span>
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
            ${notice && html`<p style="color:var(--success); font-size:var(--fs-sm)" role="status">${notice}</p>`}
        </div>
        ${result && html`<${ResultsSection} locale=${locale} stale=${stale}>
            <${MomentumKpi} ledger=${result.ledger} summary=${result.summary} asset="term-deposits" settings=${settings} />
            <${AssetChart} ledger=${result.ledger} asset="term-deposits" settings=${settings} />
            <${MaturityPanel} summary=${result.summary} ledger=${result.ledger} settings=${settings} onRollover=${sv.active ? null : rollover} isRolled=${isRolled} />
            <${DepositSchedule} ledger=${result.ledger} monthlyRate=${result.summary.monthly_rate} taxRate=${settings.taxRate ?? 0.2} settings=${settings} />
            <${DepositInterest} ledger=${result.ledger} summary=${result.summary} monthlyRate=${result.summary.monthly_rate} apy=${result.summary.apy} taxRate=${settings.taxRate ?? 0.2} settings=${settings} />
            <div class="summary-cards">
                <div class="card"><div class="smallcaps">${t(locale, 'depositMaturity.projectedFv')}</div><div class="amount" style="font-size:var(--fs-md)">${formatCurrency(result.summary.projected_fv_constant_installment, locale, settings.currency)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'depositMaturity.endingValue')}</div><div class="amount" style="font-size:var(--fs-md)">${formatCurrency(result.summary.ending_value, locale, settings.currency)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'depositMaturity.monthlyRate')}</div><div class="amount" style="font-size:var(--fs-md)">${formatPercent(result.summary.monthly_rate, locale)}</div></div>
            </div>
            <${LedgerTable} rows=${result.ledger} settings=${settings} columns=${[
                {key:'date', label:t(locale, 'column.date')},
                {key:'month_start_value', label:t(locale, 'column.startValue'), fmt:'currency'},
                {key:'installment_amount', label:t(locale, 'column.installment'), fmt:'currency'},
                {key:'prorated_interest', label:t(locale, 'column.proratedInterest'), fmt:'currency'},
                {key:'expected_month_end_value', label:t(locale, 'column.expectedValue'), fmt:'currency'},
                {key:'current_value', label:t(locale, 'column.currentValue'), fmt:'currency'},
                {key:'maturity_status', label:t(locale, 'depositMaturity.status')},
            ]} />
        </${ResultsSection}>`}
        <${UndoBar} undo=${undo} locale=${settings.locale} />
        <${LedgerIo} asset="term-deposits" entries=${entries} locale=${locale} onImport=${importRows} />
        <${RelatedCalcs} current="term-deposits" settings=${settings} />
    </div>`;
}
