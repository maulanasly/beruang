import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { loadLedgers, saveLedgers, saveEntries, SAMPLE_STOCKS } from '../store.js';
import { calculateReturns, fetchQuote, searchIdx } from '../api.js';
import { formatCurrency, formatPercent, displaySymbol, errorMessage, todayIso, formatDate } from '../utils.js';
import { HoldingsResults } from './HoldingsResults.js';
import { DividendFocus } from './DividendFocus.js';
import { PriceHistory } from './PriceHistory.js';
import { LedgerIo } from './LedgerIo.js';
import { HowTo } from './HowTo.js';
import { Crumbs } from './Crumbs.js';
import { RelatedCalcs } from './RelatedCalcs.js';
import { InfoTip } from './InfoTip.js';
import { t } from '../i18n.js';
import { holdingKey, latestRowOf, upgradeStocks } from '../holdings.js';
import { rowsError } from '../validate.js';
import { AmountInput } from './AmountInput.js';
import { readSharedState, ShareLink, normalizeLedgerEntries, calcSnapshot } from '../share.js';
import { ResultsSection, ResultStatus } from './ResultStatus.js';
import { useSharedView, SharedBanner } from './SharedView.js';
import { useUndo, UndoBar } from './Undo.js';

let searchTimer = null;

export function Stocks({ settings }) {
    const locale = settings.locale;
    // "BBRI" means the IDX listing when that is the chosen market.
    const quoteCode = (sym) => {
        const code = sym.trim().toUpperCase();
        return settings.market === 'IDX' && !/[.^]/.test(code) ? `${code}.JK` : code;
    };
    const show = (sym) => displaySymbol(sym, settings.market);
    const [entries, setEntries] = useState(()=> loadLedgers().stocks);
    const [result, setResult] = useState(()=> loadLedgers().results.stocks);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [quoteSym, setQuoteSym] = useState('BBCA.JK');
    const [lastQuote, setLastQuote] = useState(null);
    const [quoteLoading, setQuoteLoading] = useState(false);
    const [quoteStatus, setQuoteStatusRaw] = useState('');
    const [quoteIsError, setQuoteIsError] = useState(false);
    // Any new status resets the error flag; failures set it right after.
    const setQuoteStatus = (msg) => { setQuoteStatusRaw(msg); setQuoteIsError(false); };
    const [suggestions, setSuggestions] = useState([]);
    const [showSugg, setShowSugg] = useState(false);
    const [searching, setSearching] = useState(false);
    const [searchFailed, setSearchFailed] = useState(false);
    const [searched, setSearched] = useState(''); // query the current list answers
    const [activeSugg, setActiveSugg] = useState(-1);
    // Progressive disclosure: market tools stay open until the first
    // calculation, then collapse; the user owns the toggle afterwards.
    const [toolsOpen, setToolsOpen] = useState(() => !loadLedgers().results.stocks);
    const [syncing, setSyncing] = useState(false);
    const [syncMsg, setSyncMsg] = useState('');
    const sv = useSharedView();
    const undo = useUndo();

    // Price requests finish later: they must see the rows as they are then.
    const latest = useRef(entries);
    latest.current = entries;
    const mounted = useRef(true);
    function update(next) {
        latest.current = next;
        setEntries(next);
        persist(next);
    }

    // Shared view never writes the visitor's own ledger.
    function persist(next) {
        if (!sv.isActive()) saveEntries('stocks', next);
    }

    useEffect(()=> {
        const l=loadLedgers(); setEntries(l.stocks); setResult(l.results.stocks);
        const shared = readSharedState();
        if (shared) { sv.enter(); onCalc(upgradeStocks(shared.entries)); }
        return () => { mounted.current = false; clearTimeout(searchTimer); };
    }, []);

    function onSymbolInput(value) {
        setQuoteSym(value);
        setShowSugg(true);
        setActiveSugg(-1);
        clearTimeout(searchTimer);
        if (!value.trim()) { setSuggestions([]); setSearching(false); setSearched(''); return; }
        setSearching(true);
        searchTimer = setTimeout(async () => {
            try {
                const r = await searchIdx(value);
                setSuggestions(r.items || []); setSearchFailed(false);
            } catch { setSuggestions([]); setSearchFailed(true); }
            finally { setSearching(false); setSearched(value); }
        }, 300);
    }

    function pickSuggestion(item) {
        setQuoteSym(item.symbol);
        setSuggestions([]);
        setShowSugg(false);
        setActiveSugg(-1);
        setSearched('');
    }

    // Combobox keys (WAI-ARIA list autocomplete): arrows move the active
    // option, Enter picks it, Escape closes the list and keeps the text.
    function onSymbolKey(e) {
        const open = showSugg && suggestions.length > 0;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!suggestions.length) return;
            e.preventDefault();
            setShowSugg(true);
            const n = suggestions.length;
            setActiveSugg(i => e.key === 'ArrowDown' ? (i + 1) % n : (i <= 0 ? n - 1 : i - 1));
        } else if (e.key === 'Enter' && open && activeSugg >= 0) {
            e.preventDefault();
            pickSuggestion(suggestions[activeSugg]);
        } else if (e.key === 'Escape' && open) {
            e.preventDefault();
            setShowSugg(false);
            setActiveSugg(-1);
        }
    }

    async function doQuote() {
        if (!quoteSym.trim()) { setQuoteStatus(t(locale, 'market.chooseStockCode')); return; }
        setQuoteLoading(true); setQuoteStatus('');
        try {
            const q = await fetchQuote(quoteCode(quoteSym));
            setLastQuote(q);
        } catch (e) { setQuoteStatus(errorMessage(e, locale)); setQuoteIsError(true); }
        finally { setQuoteLoading(false); }
    }

    // A price belongs in a row dated the day it was traded: written into an
    // older row it would claim the gain came sooner. Value = price × shares,
    // so without a share count only the yield is filled in.
    function withQuote(rows, q) {
        const date = q.as_of || todayIso();
        const pct = q.dividend_yield != null ? (q.dividend_yield * 100).toFixed(2) : null;
        const i = latestRowOf(rows, q.symbol);
        const fresh = { symbol: q.symbol, date, installment_amount: 0, withdrawal: 0, dividends: 0, dividend_yield: pct };
        if (i < 0) return { rows: [...rows, { ...fresh, current_value: '' }], row: rows.length + 1, status: 'needShares' };
        const old = rows[i];
        const shares = Number(old.shares);
        const dividend_yield = pct ?? old.dividend_yield;
        const edit = (change) => rows.map((e, k) => k === i ? { ...e, dividend_yield, ...change } : e);
        if (!(shares > 0)) return { rows: edit({}), row: i + 1, status: 'needShares' };
        const current_value = String(Math.round(q.price * shares));
        if (String(old.date) < date) {
            return { rows: [...rows, { ...fresh, symbol: old.symbol, dividend_yield, shares: old.shares, current_value }], row: rows.length + 1, status: 'updatedRow' };
        }
        // A value recorded after this price was traded is the better one.
        const filled = String(old.current_value ?? '').trim() !== '';
        if (String(old.date) > date && filled) return { rows: edit({}), row: i + 1, status: 'newerRow' };
        return { rows: edit({ current_value }), row: i + 1, status: 'updatedRow' };
    }

    async function applyLatest() {
        if (!quoteSym.trim()) { setQuoteStatus(t(locale, 'market.chooseStockCode')); return; }
        setQuoteLoading(true); setQuoteStatus('');
        try {
            const q = await fetchQuote(quoteCode(quoteSym));
            setLastQuote(q);
            if (!mounted.current) return;
            const r = withQuote(latest.current, q);
            update(r.rows);
            setQuoteStatus(t(locale, `market.${r.status}`, { row: r.row, symbol: show(q.symbol), date: formatDate(q.as_of, locale) }));
        } catch (e) { setQuoteStatus(errorMessage(e, locale)); setQuoteIsError(true); }
        finally { setQuoteLoading(false); }
    }

    function upd(idx, field, val){
        const next = entries.map((e,i)=> i===idx ? {...e,[field]:val}:e);
        setEntries(next);
        persist(next);
    }
    function addRow(){
        const next = [...entries, { symbol: entries[entries.length - 1]?.symbol ?? 'BBCA.JK', date:todayIso(), installment_amount:0, withdrawal:0, dividends:0, dividend_yield:null, current_value:'' }];
        setEntries(next);
        persist(next);
    }
    function rm(idx){
        const prev = entries;
        const next = entries.filter((_,i)=>i!==idx);
        setEntries(next);
        persist(next);
        undo.offer(t(locale, 'undo.rowRemoved'), () => { setEntries(prev); persist(prev); });
    }
    function loadSample(){
        const next = SAMPLE_STOCKS.map(e => ({ ...e }));
        setEntries(next);
        persist(next);
    }
    function saveShared() {
        const l = loadLedgers();
        l.stocks = entries;
        l.results.stocks = result;
        saveLedgers(l);
        sv.leave();
    }
    function backToMine() {
        const l = loadLedgers();
        setEntries(l.stocks); setResult(l.results.stocks); setError('');
        sv.leave();
    }
    // Persist imports immediately (navigating away must not lose them)
    // and invalidate the calculated snapshot so the dashboard flags edits.
    // Importing is an explicit act on the visitor's own ledger.
    function importRows(rows) {
        const before = loadLedgers();
        const prevRows = before.stocks;
        const prevResult = before.results.stocks;
        sv.leave();
        setEntries(rows);
        saveEntries('stocks', rows);
        const ledgers = loadLedgers();
        ledgers.results.stocks = null;
        saveLedgers(ledgers);
        undo.offer(t(locale, 'undo.imported', { rows: rows.length }), () => {
            const l = loadLedgers();
            l.stocks = prevRows;
            l.results.stocks = prevResult;
            saveLedgers(l);
            setEntries(prevRows); setResult(prevResult);
        });
    }
    function applyDividendFocus(symbol, yieldPct) {
        const i = latestRowOf(entries, symbol);
        const next = i >= 0 ? entries.map((e, k) => k === i ? { ...e, dividend_yield: yieldPct } : e)
            : [...entries, { symbol, date: todayIso(), installment_amount: 0, withdrawal: 0, dividends: 0, dividend_yield: yieldPct, current_value: '' }];
        setEntries(next);
        persist(next);
        setQuoteSym(symbol);
    }

    async function onCalc(rowsOverride){
        const rows = rowsOverride || entries;
        setLoading(true); setError('');
        // Show the shared rows even when they can't be calculated; never the
        // visitor's own rows and result under the shared banner.
        if (rowsOverride) { setEntries(rowsOverride); setResult(null); }
        if (!rows.length) {
            setLoading(false);
            setError(t(locale, 'error.atLeastOneRow'));
            return;
        }
        if (rows.some((e) => !e.date)) {
            setLoading(false);
            setError(t(locale, 'error.everyRowDate'));
            return;
        }
        const invalid = rowsError(rows, locale, t(locale, 'form.sell'));
        if (invalid) { setLoading(false); setError(invalid); return; }
        try{
            const payload = { entries: normalizeLedgerEntries('stocks', rows) };
            const data = await calculateReturns('stocks', payload);
            data.calculatedAt = new Date().toISOString();
            data.calcSnapshot = calcSnapshot('stocks', rows);
            setResult(data);
            if (!sv.isActive()) { const l=loadLedgers(); l.stocks=rows; l.results.stocks=data; saveLedgers(l); }
            requestAnimationFrame(() => {
                document.querySelector('[data-results]')?.scrollIntoView();
                document.getElementById('results-heading')?.focus({ preventScroll: true });
            });
        }catch(e){ setError(errorMessage(e, locale)); } finally{ setLoading(false); }
    }
    async function syncAll(){
        const symbols = [...new Map(entries.filter(e => holdingKey(e.symbol)).map(e => [holdingKey(e.symbol), e.symbol])).values()];
        if(!symbols.length){ setSyncMsg(t(locale, 'market.syncNoSymbols')); return; }
        setSyncing(true); setSyncMsg('');
        const quotes = await Promise.all(symbols.map(sym => fetchQuote(quoteCode(sym)).catch(() => null)));
        if (!mounted.current) return;
        // Apply to the rows as they are now, so edits made while the prices
        // were loading stay.
        let next = latest.current;
        const count = { updatedRow: 0, needShares: 0, newerRow: 0 };
        const dates = [];
        for (const q of quotes) {
            if (!q || latestRowOf(next, q.symbol) < 0) continue;
            const r = withQuote(next, q);
            next = r.rows;
            count[r.status]++;
            if (r.status === 'updatedRow') dates.push(q.as_of);
        }
        update(next);
        setSyncing(false);
        setSyncMsg([
            t(locale, 'market.syncSummary', { updated: count.updatedRow, failed: quotes.filter(q => !q).length, skipped: count.needShares }),
            count.newerRow ? t(locale, 'market.syncNewer', { count: count.newerRow }) : '',
            dates.length ? t(locale, 'market.syncAsOf', { date: formatDate(dates.sort()[0], locale) }) : '',
        ].filter(Boolean).join(' '));
    }

    const stale = !!result?.calcSnapshot && calcSnapshot('stocks', entries) !== result.calcSnapshot;
    return html`<div>
        <${Crumbs} locale=${locale} currentKey="nav.stocks" />
        <div class="page-head"><h1>${t(locale, 'nav.stocks')}</h1><p class="muted">${t(locale, 'calc.stSubtitle')} <${InfoTip} locale=${locale} tipKey="glossary.dividendYield" /></p></div>
        <${HowTo} locale=${locale} startOpen=${!result} steps=${[t(locale,'howto.st1'), t(locale,'howto.existing'), t(locale,'howto.st2'), t(locale,'howto.st3')]} />
        ${sv.active && html`<${SharedBanner} locale=${locale} count=${entries.length} mineCount=${loadLedgers().stocks.length} onSave=${saveShared} onBack=${backToMine} />`}
        <details class="card market-tools" open=${toolsOpen || null} onToggle=${e => setToolsOpen(e.target.open)}>
            <summary>${t(locale, 'market.liveIdxPrice')}</summary>
            <p class="muted" style="font-size:var(--fs-sm)">${t(locale, 'market.helperNote')}</p>
            <div class="entry-grid" style="--cols:1">
                <div style="position:relative">
                    <label>${t(locale, 'form.stockCode')}
                        <input value=${quoteSym}
                            role="combobox" aria-autocomplete="list" aria-controls="stock-suggest"
                            aria-expanded=${showSugg && suggestions.length > 0}
                            aria-activedescendant=${showSugg && activeSugg >= 0 ? `stock-opt-${activeSugg}` : null}
                            onInput=${e=>onSymbolInput(e.target.value)}
                            onKeyDown=${onSymbolKey}
                            onFocus=${()=>setShowSugg(true)}
                            onBlur=${()=>setTimeout(()=>{ setShowSugg(false); setActiveSugg(-1); }, 120)}
                            placeholder=${t(locale, 'market.searchPlaceholder')}
                            autocomplete="off" style="width:100%" />
                    </label>
                    <ul id="stock-suggest" class="suggest-list" role="listbox" aria-label=${t(locale, 'form.stockCode')} hidden=${!(showSugg && suggestions.length > 0)}>
                        ${suggestions.map((s, i) => html`<li id=${`stock-opt-${i}`} role="option" aria-selected=${i === activeSugg} class=${i === activeSugg ? 'active' : null}
                            onMouseEnter=${() => setActiveSugg(i)}
                            onMouseDown=${e=>{e.preventDefault(); pickSuggestion(s);}}>
                            <span style="font-family:monospace; font-weight:600">${show(s.symbol)}</span>
                            <span class="muted"> ${s.name}</span>
                        </li>`)}
                    </ul>
                    <p class="muted" role="status" style="font-size:var(--fs-sm); margin:2px 0 0">${searching ? t(locale, 'market.searching')
                        : showSugg && searched && searched === quoteSym && !suggestions.length ? t(locale, searchFailed ? 'market.searchDown' : 'market.noMatches') : ''}</p>
                </div>
            </div>
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:8px">
                <button class="btn-ghost btn-sm" onClick=${doQuote} disabled=${quoteLoading || !quoteSym.trim()}>${quoteLoading ? t(locale, 'market.fetchingQuote') : t(locale, 'ui.fetchQuote')}</button>
                <button class="btn-ghost btn-sm" onClick=${applyLatest} disabled=${quoteLoading || !quoteSym.trim()}>${t(locale, 'market.applyLatestPrice')}</button>
                <button class="btn-ghost btn-sm" onClick=${syncAll} disabled=${syncing}>${syncing ? t(locale, 'market.syncingPrices') : t(locale, 'market.syncAllPrices')}</button>
                ${lastQuote && html`<span class="muted" style="font-size:var(--fs-sm)">${t(locale, 'market.lastFetched')}: <strong>${formatCurrency(lastQuote.price, locale, lastQuote.currency)}</strong> ${show(lastQuote.symbol)}${typeof lastQuote.dividend_yield === 'number' ? ` · ${t(locale, 'market.dividendYield')} ${formatPercent(lastQuote.dividend_yield, locale)}` : ''}${lastQuote.delayed ? ` · ${t(locale, 'market.delayedAsOf', { date: formatDate(lastQuote.as_of, locale) })}` : ''}</span>`}
            </div>
            ${quoteStatus && (quoteIsError
                ? html`<p style="font-size:var(--fs-sm); color:var(--danger)" role="alert">${quoteStatus}</p>`
                : html`<p class="muted" style="font-size:var(--fs-sm)" role="status">${quoteStatus}</p>`)}
            ${syncMsg && html`<p class="muted" style="font-size:var(--fs-sm)">${syncMsg}</p>`}
        </details>
        <div class="card">
            <div class="section-intro">
                <strong>${t(locale, 'market.ledgerTitle')}</strong>
                <span class="muted">${t(locale, 'market.ledgerHint')}</span>
            </div>
            ${entries.map((e,idx)=> html`<div class="deposit-row ledger-row">
                <div class="deposit-row__head">
                    <strong class="ledger-row__label">${t(locale, 'market.row')} ${idx + 1}${e.date ? html` <span class="muted">· ${e.date}</span>` : ''}</strong>
                    <button class="btn-ghost btn-sm" onClick=${()=>rm(idx)} aria-label=${`${t(locale, 'common.remove')} ${t(locale, 'market.row')} ${idx + 1}`}>${t(locale, 'common.remove')}</button>
                </div>
                <div class="ledger-row__grid">
                    <label>${t(locale, 'form.stockCode')} <input value=${e.symbol||''} onInput=${ev=>upd(idx,'symbol',ev.target.value)} placeholder="BBCA.JK" /></label>
                    <label>${t(locale, 'form.date')} <input type="date" value=${e.date} onInput=${ev=>upd(idx,'date',ev.target.value)} /></label>
                    <label>${t(locale, 'form.buy')} <${AmountInput} locale=${locale} value=${e.installment_amount} onInput=${ev=>upd(idx,'installment_amount',ev.target.value)} /></label>
                    <label>${t(locale, 'form.sell')} <${AmountInput} locale=${locale} value=${e.withdrawal ?? 0} onInput=${ev=>upd(idx,'withdrawal',ev.target.value)} /></label>
                    <label class="ledger-row__key">${t(locale, 'form.currentValue')} <${AmountInput} locale=${locale} value=${e.current_value} onInput=${ev=>upd(idx,'current_value',ev.target.value)} /></label>
                    <label for=${`st-shares-${idx}`}><span>${t(locale, 'form.sharesHeld')} <${InfoTip} locale=${locale} tipKey="glossary.sharesHeld" /></span> <${AmountInput} id=${`st-shares-${idx}`} locale=${locale} value=${e.shares ?? ''} onInput=${ev=>upd(idx,'shares',ev.target.value)} /></label>
                    <label>${t(locale, 'form.dividends')} <${AmountInput} locale=${locale} value=${e.dividends} onInput=${ev=>upd(idx,'dividends',ev.target.value)} /></label>
                    <label>${t(locale, 'column.dividendYield')} (%) <input type="number" step="0.01" value=${e.dividend_yield??''} onInput=${ev=>upd(idx,'dividend_yield',ev.target.value?ev.target.value:null)} /></label>
                </div>
            </div>`)}
            <button class="btn-ghost" onClick=${addRow}>${t(locale, 'common.addRow')}</button>
            ${!entries.length && html`<button class="btn-ghost" style="margin-left:8px" onClick=${loadSample}>${t(locale, 'overview.loadDemo')}</button>`}
            <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
                <button onClick=${()=>onCalc()} disabled=${loading}>${loading ? t(locale, 'common.calculating') : t(locale, 'common.calculateReturns')}</button>
                <${ShareLink} route="stocks" state=${{ entries }} locale=${locale} />
            </div>
            <${ResultStatus} locale=${locale} stale=${stale} />
            ${error && html`<p style="color:var(--danger)" role="alert">${error}</p>`}
        </div>
        ${result && html`<${ResultsSection} locale=${locale} stale=${stale}>
            <${HoldingsResults} result=${result} asset="stocks" settings=${settings} />
        </${ResultsSection}>`}
        <${DividendFocus} settings=${settings} onApply=${applyDividendFocus} />
        ${(result || lastQuote) && html`<${PriceHistory} symbol=${quoteSym} settings=${settings} />`}
        <${UndoBar} undo=${undo} locale=${locale} />
        <${LedgerIo} asset="stocks" entries=${entries} locale=${locale} onImport=${importRows} />
        <${RelatedCalcs} current="stocks" settings=${settings} />
    </div>`;
}
