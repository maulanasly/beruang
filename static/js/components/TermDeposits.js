import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { loadLedgers, saveLedgers, saveEntries, SAMPLE_TD } from '../store.js';
import { calculateReturns } from '../api.js';
import { t } from '../i18n.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink, normalizeLedgerEntries, calcSnapshot } from '../share.js';
import { LedgerIo } from './LedgerIo.js';
import { DepositResults } from './DepositResults.js';
import { addMonths, maturityOf, ratePct, upgradeDeposits, LPS, TAX_FREE_LIMIT_IDR, DEFAULT_RATE_PCT } from '../deposits.js';
import { formatCurrency, formatFixed, errorMessage, todayIso, formatDate } from '../utils.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { InfoTip } from './InfoTip.js';
import { ResultsSection, ResultStatus } from './ResultStatus.js';
import { useSharedView, SharedBanner } from './SharedView.js';
import { useUndo, UndoBar } from './Undo.js';

export function TermDeposits({ settings }) {
    const [entries, setEntries] = useState(()=> loadLedgers()['term-deposits'].entries);
    const [result, setResult] = useState(()=> loadLedgers().results['term-deposits']);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const sv = useSharedView();
    const undo = useUndo();

    // Shared view never writes the visitor's own ledger.
    function persist(next) {
        if (!sv.isActive()) saveEntries('term-deposits', next);
    }

    // One-tap rollover: principal plus net interest moves into a new deposit
    // at the same rate and term; both stay editable for the bank's new offer.
    function rollover(d) {
        const next = [...entries, {
            date: d.maturity_date, amount: Math.round(d.maturity_value * 100) / 100, interest_rate: +(d.annual_rate * 100).toFixed(4),
            term_months: d.term_months, maturity_date: '', rollover: 1,
        }];
        setEntries(next);
        persist(next);
        onCalc(next, t(settings.locale, 'deposit.rolledOver'));
    }

    useEffect(()=> {
        const l=loadLedgers(); setEntries(l['term-deposits'].entries); setResult(l.results['term-deposits']);
        const shared = readSharedState();
        if (shared?.entries) { sv.enter(); onCalc(upgradeDeposits(shared.entries, shared.apy)); }
    }, []);

    function upd(idx, f, v){
        const next = entries.map((e,i)=> i===idx ? {...e,[f]:v}:e);
        // The derived maturity date is not stored, so it follows start + term.
        if (f === 'maturity_date' && v === maturityOf({ ...next[idx], maturity_date: '' })) next[idx].maturity_date = '';
        setEntries(next);
        persist(next);
    }
    function addRow(){
        const last = entries[entries.length - 1];
        const next = [...entries, { date: todayIso(), amount: settings.currency === 'IDR' ? 10000000 : 1000, interest_rate: last?.interest_rate ?? DEFAULT_RATE_PCT, term_months: 12, maturity_date: '', rollover: 0 }];
        setEntries(next);
        persist(next);
    }
    function rm(idx){
        const prev = entries;
        const next = entries.filter((_,i)=>i!==idx);
        setEntries(next);
        persist(next);
        undo.offer(t(settings.locale, 'undo.rowRemoved'), () => { setEntries(prev); persist(prev); });
    }
    function loadSample(){
        const next = SAMPLE_TD.entries.map(e => ({ ...e }));
        setEntries(next);
        persist(next);
    }
    function saveShared() {
        const l = loadLedgers();
        l['term-deposits'] = { entries };
        l.results['term-deposits'] = result;
        saveLedgers(l);
        sv.leave();
    }
    function backToMine() {
        const l = loadLedgers();
        setEntries(l['term-deposits'].entries); setResult(l.results['term-deposits']); setError(''); setNotice('');
        sv.leave();
    }
    // Persist imports immediately (navigating away must not lose them)
    // and invalidate the calculated snapshot so the dashboard flags edits.
    // Files from before per-deposit rates take the snapshot's APY, or the
    // rate of the current rows. Importing is an explicit act on the
    // visitor's own ledger.
    function importRows(imported, apy) {
        const current = ratePct(entries[0]?.interest_rate);
        const rows = upgradeDeposits(imported, apy ?? (Number.isFinite(current) ? current / 100 : undefined));
        const before = loadLedgers();
        const prevTd = before['term-deposits'];
        const prevResult = before.results['term-deposits'];
        undo.offer(t(settings.locale, 'undo.imported', { rows: rows.length }), () => {
            const l = loadLedgers();
            l['term-deposits'] = prevTd;
            l.results['term-deposits'] = prevResult;
            saveLedgers(l);
            setEntries(prevTd.entries); setResult(prevResult);
        });
        sv.leave();
        setEntries(rows);
        setResult(null);
        saveEntries('term-deposits', rows);
        const ledgers = loadLedgers();
        ledgers.results['term-deposits'] = null;
        saveLedgers(ledgers);
    }

    function problem(rows) {
        const locale = settings.locale;
        if (!rows.length) return t(locale, 'error.atLeastOneRow');
        for (const [i, e] of rows.entries()) {
            const row = i + 1, rate = ratePct(e.interest_rate), term = Number(e.term_months);
            if (!e.date) return t(locale, 'error.everyRowDate');
            if (!(Number(e.amount) > 0)) return t(locale, 'deposit.badAmount', { row });
            if (!(rate >= 0 && rate <= 100)) return t(locale, 'deposit.badRate', { row });
            if (!(Number.isInteger(term) && term >= 1 && term <= 120)) return t(locale, 'deposit.badTerm', { row });
            if (maturityOf(e) <= e.date || maturityOf(e) > addMonths(e.date, 120)) return t(locale, 'deposit.badMaturity', { row });
        }
        return '';
    }

    async function onCalc(rowsOverride, doneNotice = ''){
        const rows = rowsOverride || entries;
        setLoading(true); setError(''); setNotice('');
        if (rowsOverride) setEntries(rowsOverride);
        const invalid = problem(rows);
        if (invalid) {
            setLoading(false);
            setError(invalid);
            return;
        }
        try{
            const data = await calculateReturns('term-deposits', {
                deposits: normalizeLedgerEntries('term-deposits', rows),
                as_of: todayIso(),
                tax_rate: settings.taxRate ?? 0.2,
                tax_free_limit: settings.currency === 'IDR' ? TAX_FREE_LIMIT_IDR : 0,
            });
            data.calculatedAt = new Date().toISOString();
            data.calcSnapshot = calcSnapshot('term-deposits', rows);
            setResult(data);
            if (!sv.isActive()) { const l=loadLedgers(); l['term-deposits']={entries:rows}; l.results['term-deposits']=data; saveLedgers(l); }
            setNotice(doneNotice);
            requestAnimationFrame(() => {
                document.querySelector('[data-results]')?.scrollIntoView();
                document.getElementById('results-heading')?.focus({ preventScroll: true });
            });
        }catch(e){ setError(errorMessage(e, settings.locale)); } finally{ setLoading(false); }
    }

    const locale = settings.locale;
    const stale = !!result?.calcSnapshot && calcSnapshot('term-deposits', entries) !== result.calcSnapshot;
    // Rupiah deposits only: the guarantee caps differ for foreign currency.
    const overLps = settings.currency === 'IDR' && entries.some(e => maturityOf(e) > todayIso() && ratePct(e.interest_rate) > LPS.bankPct);
    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.termDeposits" />
        <div class="page-head"><h1>${t(locale, 'nav.termDeposits')}</h1><p class="muted">${t(locale, 'calc.tdSubtitle')}</p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale,'howto.td1'), t(locale,'howto.td2'), t(locale,'howto.td3')]} />
        ${sv.active && html`<${SharedBanner} locale=${locale} count=${entries.length} mineCount=${loadLedgers()['term-deposits'].entries.length} onSave=${saveShared} onBack=${backToMine} />`}
        <div class="card">
            ${entries.map((e,idx)=> html`<div class="deposit-row">
                <div class="deposit-row__head"><span class="smallcaps">${t(locale, 'market.row')} ${idx + 1}</span><button class="btn-ghost btn-sm" onClick=${()=>rm(idx)}>${t(locale, 'common.remove')}</button></div>
                <div class="entry-grid" style="--cols:4">
                <label>${t(locale, 'deposit.startDate')} <input type="date" value=${e.date} onInput=${ev=>upd(idx,'date',ev.target.value)} /></label>
                <label>${t(locale, 'deposit.amount')} <${AmountInput} locale=${locale} value=${e.amount} onInput=${ev=>upd(idx,'amount',ev.target.value)} /></label>
                <label>${t(locale, 'deposit.rate')} <input type="text" inputmode="decimal" value=${typeof e.interest_rate === 'number' ? String(e.interest_rate).replace('.', locale === 'id-ID' ? ',' : '.') : e.interest_rate} onInput=${ev=>upd(idx,'interest_rate',ev.target.value)} /></label>
                <label for=${`td-term-${idx}`}>${t(locale, 'form.termMonths')} <${InfoTip} locale=${locale} tipKey="glossary.termMonths" /> <input id=${`td-term-${idx}`} type="number" min="1" max="120" value=${e.term_months} onInput=${ev=>upd(idx,'term_months',ev.target.value)} /></label>
                </div>
                <details class="maturity-details">
                    <summary>${t(locale, 'form.maturityDate')} <${InfoTip} locale=${locale} tipKey="glossary.maturityDate" />${e.date ? ` · ${formatDate(maturityOf(e), locale)}` : ''}</summary>
                    <label>${t(locale, 'form.maturityDate')} <input type="date" value=${maturityOf(e)} onInput=${ev=>upd(idx,'maturity_date',ev.target.value)} /></label>
                </details>
                ${!!e.rollover && html`<p class="muted" style="font-size:var(--fs-sm); margin:8px 0 0">${t(locale, 'deposit.isRollover')}</p>`}
            </div>`)}
            ${overLps && html`<p class="attention-panel" style="font-size:var(--fs-sm)" role="note">${t(locale, 'deposit.lpsNote', { bank: formatFixed(LPS.bankPct, locale, 2), bpr: formatFixed(LPS.bprPct, locale, 2), until: formatDate(LPS.until, locale), max: formatCurrency(LPS.maxPerBank, locale, 'IDR') })}</p>`}
            <div id="td-rows-end" style="display:flex; gap:8px; flex-wrap:wrap">
                <button class="btn-ghost" onClick=${addRow}>${t(locale, 'common.addRow')}</button>
                ${!entries.length && html`<button class="btn-ghost" onClick=${loadSample}>${t(locale, 'overview.loadDemo')}</button>`}
            </div>
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap; align-items:center">
                <button onClick=${()=>onCalc()} disabled=${loading}>${loading ? t(locale, 'common.calculating') : t(locale, 'common.calculateReturns')}</button>
                <${ShareLink} route="term-deposits" state=${{ entries }} locale=${locale} />
                <span class="muted" style="font-size:var(--fs-sm)" title=${t(locale, 'share.autoCalc')}>${t(locale, 'share.rowCount', { count: entries.length })}</span>
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
            ${notice && html`<p style="color:var(--success); font-size:var(--fs-sm)" role="status">${notice}</p>`}
        </div>
        ${result && html`<${ResultsSection} locale=${locale} stale=${stale}>
            <${DepositResults} result=${result} settings=${settings} onRollover=${sv.active || stale ? null : rollover} />
        </${ResultsSection}>`}
        <${UndoBar} undo=${undo} locale=${settings.locale} />
        <${LedgerIo} asset="term-deposits" entries=${entries} locale=${locale} onImport=${importRows} />
        <${RelatedCalcs} current="term-deposits" settings=${settings} />
    </div>`;
}
