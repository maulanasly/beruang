import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { loadLedgers, saveLedgers, saveEntries, SAMPLE_MF } from '../store.js';
import { calculateReturns } from '../api.js';
import { t } from '../i18n.js';
import { errorMessage, todayIso } from '../utils.js';
import { rowsError } from '../validate.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink, normalizeLedgerEntries, calcSnapshot } from '../share.js';
import { LedgerTable, SummaryCards } from './AssetForm.js';
import { LedgerIo } from './LedgerIo.js';
import { MomentumKpi } from './MomentumKpi.js';
import { AssetChart } from './AssetChart.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { InfoTip } from './InfoTip.js';
import { ResultsSection, ResultStatus } from './ResultStatus.js';
import { useSharedView, SharedBanner } from './SharedView.js';
import { useUndo, UndoBar } from './Undo.js';

export function MutualFunds({ settings }) {
    const [entries, setEntries] = useState(()=> loadLedgers()['mutual-funds']);
    const [result, setResult] = useState(()=> loadLedgers().results['mutual-funds']);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const sv = useSharedView();
    const undo = useUndo();

    useEffect(()=> {
        const l=loadLedgers(); setEntries(l['mutual-funds']); setResult(l.results['mutual-funds']);
        const shared = readSharedState();
        if (shared) { sv.enter(); onCalc(shared.entries); }
    }, []);

    // Shared view never writes the visitor's own ledger.
    function persist(next) {
        if (!sv.isActive()) saveEntries('mutual-funds', next);
    }
    function updateRow(idx, field, value) {
        const next = entries.map((e,i)=> i===idx ? {...e, [field]: value} : e);
        setEntries(next);
        persist(next);
    }
    function addRow(){
        const next = [...entries, { date:todayIso(), installment_amount:0, current_value:'' }];
        setEntries(next);
        persist(next);
    }
    function removeRow(idx){
        const prev = entries;
        const next = entries.filter((_,i)=>i!==idx);
        setEntries(next);
        persist(next);
        undo.offer(t(settings.locale, 'undo.rowRemoved'), () => { setEntries(prev); persist(prev); });
    }
    function loadSample(){
        const next = SAMPLE_MF.map(e => ({ ...e }));
        setEntries(next);
        persist(next);
    }
    function saveShared() {
        const ledgers = loadLedgers();
        ledgers['mutual-funds'] = entries;
        ledgers.results['mutual-funds'] = result;
        saveLedgers(ledgers);
        sv.leave();
    }
    function backToMine() {
        const l = loadLedgers();
        setEntries(l['mutual-funds']); setResult(l.results['mutual-funds']); setError('');
        sv.leave();
    }
    // Persist imports immediately (navigating away must not lose them)
    // and invalidate the calculated snapshot so the dashboard flags edits.
    // Importing is an explicit act on the visitor's own ledger.
    function importRows(rows) {
        const before = loadLedgers();
        const prevRows = before['mutual-funds'];
        const prevResult = before.results['mutual-funds'];
        sv.leave();
        setEntries(rows);
        saveEntries('mutual-funds', rows);
        const ledgers = loadLedgers();
        ledgers.results['mutual-funds'] = null;
        saveLedgers(ledgers);
        undo.offer(t(settings.locale, 'undo.imported', { rows: rows.length }), () => {
            const l = loadLedgers();
            l['mutual-funds'] = prevRows;
            l.results['mutual-funds'] = prevResult;
            saveLedgers(l);
            setEntries(prevRows); setResult(prevResult);
        });
    }

    async function onCalc(rowsOverride){
        const rows = rowsOverride || entries;
        setLoading(true); setError('');
        // Show the shared rows even when they can't be calculated; never the
        // visitor's own rows and result under the shared banner.
        if (rowsOverride) { setEntries(rowsOverride); setResult(null); }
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
        const invalid = rowsError(rows, settings.locale);
        if (invalid) { setLoading(false); setError(invalid); return; }
        try{
            const payload = { entries: normalizeLedgerEntries('mutual-funds', rows) };
            const data = await calculateReturns('mutual-funds', payload);
            data.calculatedAt = new Date().toISOString();
            data.calcSnapshot = calcSnapshot('mutual-funds', rows);
            setResult(data);
            if (!sv.isActive()) { const ledgers = loadLedgers(); ledgers['mutual-funds']=rows; ledgers.results['mutual-funds']=data; saveLedgers(ledgers); }
            requestAnimationFrame(() => {
                document.querySelector('[data-results]')?.scrollIntoView();
                document.getElementById('results-heading')?.focus({ preventScroll: true });
            });
        }catch(e){ setError(errorMessage(e, settings.locale)); }
        finally{ setLoading(false); }
    }

    const locale = settings.locale;
    const stale = !!result?.calcSnapshot && calcSnapshot('mutual-funds', entries) !== result.calcSnapshot;
    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.mutualFunds" />
        <div class="page-head"><h1>${t(locale, 'nav.mutualFunds')}</h1><p class="muted">${t(locale, 'calc.mfSubtitle')} <${InfoTip} locale=${locale} tipKey="glossary.xirr" /></p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale,'howto.mf1'), t(locale,'howto.mf2'), t(locale,'howto.mf3')]} />
        ${sv.active && html`<${SharedBanner} locale=${locale} count=${entries.length} mineCount=${loadLedgers()['mutual-funds'].length} onSave=${saveShared} onBack=${backToMine} />`}
        <div class="card">
            ${entries.map((e,idx)=> html`<div class="entry-grid" style="--cols:3">
                <label>${t(locale, 'form.date')} <input type="date" value=${e.date} onInput=${ev=>updateRow(idx,'date',ev.target.value)} /></label>
                <label>${t(locale, 'form.installmentAmount')} <${AmountInput} locale=${locale} value=${e.installment_amount} onInput=${ev=>updateRow(idx,'installment_amount',ev.target.value)} /></label>
                <label>${t(locale, 'form.currentValue')} <${AmountInput} locale=${locale} value=${e.current_value} onInput=${ev=>updateRow(idx,'current_value',ev.target.value)} /></label>
                <button class="btn-ghost btn-sm" onClick=${()=>removeRow(idx)}>${t(locale, 'common.remove')}</button>
            </div>`)}
            <button class="btn-ghost" onClick=${addRow}>${t(locale, 'common.addRow')}</button>
            ${!entries.length && html`<button class="btn-ghost" style="margin-left:8px" onClick=${loadSample}>${t(locale, 'overview.loadDemo')}</button>`}
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
                <button onClick=${()=>onCalc()} disabled=${loading}>${loading ? t(locale, 'common.calculating') : t(locale, 'common.calculateReturns')}</button>
                <${ShareLink} route="mutual-funds" state=${{ entries }} locale=${locale} />
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
        </div>
        ${result && html`<${ResultsSection} locale=${locale} stale=${stale}>
            <${MomentumKpi} ledger=${result.ledger} summary=${result.summary} asset="mutual-funds" settings=${settings} />
            <${AssetChart} ledger=${result.ledger} asset="mutual-funds" settings=${settings} />
            <${SummaryCards} summary=${result.summary} settings=${settings} omit=${['xirr']} />
            <${LedgerTable} stack rows=${result.ledger} settings=${settings} columns=${[
                {key:'date', label:t(locale, 'column.date')},
                {key:'installment_amount', label:t(locale, 'column.installment'), fmt:'currency'},
                {key:'current_value', label:t(locale, 'column.currentValue'), fmt:'currency'},
                {key:'month_start_value', label:t(locale, 'column.startValue'), fmt:'currency'},
                {key:'mom_return', label:t(locale, 'column.momReturn'), fmt:'percent'},
            ]} />
        </${ResultsSection}>`}
        <${UndoBar} undo=${undo} locale=${locale} />
        <${LedgerIo} asset="mutual-funds" entries=${entries} locale=${locale} onImport=${importRows} />
        <${RelatedCalcs} current="mutual-funds" settings=${settings} />
    </div>`;
}
