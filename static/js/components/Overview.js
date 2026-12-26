import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { loadLedgers, saveLedgers, isSampleLedgers, emptyLedgers, RESTORED_EVENT } from '../store.js';
import { followLink, localize } from '../router.js';
import { calcSnapshot } from '../share.js';
import { formatCurrency, formatPercent, formatRate, todayIso, formatDate } from '../utils.js';
import { t } from '../i18n.js';
import { InfoTip } from './InfoTip.js';
import { buildMonthlyReturns, portfolioTwr } from '../finance.js';
import { buildPortfolioInterest } from '../depositInterest.js';
import { GoalsPanel } from './GoalsPanel.js';
import { PortfolioIo } from './PortfolioIo.js';
import { useUndo, UndoBar } from './Undo.js';
import { TrendChart } from './TrendChart.js';
import { DonutChart } from './DonutChart.js';
import { MonthlyReturnsTable } from './MonthlyReturnsTable.js';
import { BenchmarkPanel } from './BenchmarkPanel.js';

const ASSET_COLORS = {
    'mutual-funds': 'var(--chart-blue)',
    stocks: 'var(--chart-orange)',
    'term-deposits': 'var(--chart-green)',
};

function cumulativeByDate(entries, withPurchases) {
    const sorted = [...entries].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    let running = 0;
    return sorted.map(e => {
        running += (Number(e.installment_amount) || 0) + (withPurchases ? (Number(e.new_share_purchases) || 0) : 0);
        return { date: String(e.date), invested: running, value: Number(e.current_value) || 0 };
    });
}

function lastRow(rows) {
    return rows.length ? rows[rows.length - 1] : null;
}
function sumField(rows, ...fields) {
    return rows.reduce((s, e) => s + fields.reduce((a, f) => a + (Number(e[f]) || 0), 0), 0);
}

export function Overview({ settings }) {
    const [ledgers, setLedgers] = useState(loadLedgers());
    const undo = useUndo();
    useEffect(() => {
        const h = () => setLedgers(loadLedgers());
        window.addEventListener('storage', h);
        window.addEventListener('popstate', h);
        window.addEventListener(RESTORED_EVENT, h);
        return () => {
            window.removeEventListener('storage', h);
            window.removeEventListener('popstate', h);
            window.removeEventListener(RESTORED_EVENT, h);
        };
    }, []);

    const locale = settings.locale;
    const mfEntries = ledgers['mutual-funds'] || [];
    const stEntries = ledgers.stocks || [];
    const tdEntries = ledgers['term-deposits']?.entries || [];

    // Trust rule: dashboard numbers come from the last CALCULATED ledger
    // (validated, date-sorted server output). Raw entries are only an
    // explicitly-flagged estimate until the user presses Calculate.
    const mfLedger = ledgers.results?.['mutual-funds']?.ledger?.length
        ? ledgers.results['mutual-funds'].ledger : null;
    const stLedger = ledgers.results?.stocks?.ledger?.length
        ? ledgers.results.stocks.ledger : null;
    const tdLedger = ledgers.results?.['term-deposits']?.ledger?.length
        ? ledgers.results['term-deposits'].ledger : null;

    const mfVal = mfLedger ? Number(lastRow(mfLedger).current_value) || 0
        : mfEntries.length ? Number(mfEntries[mfEntries.length - 1].current_value) || 0 : 0;
    const stVal = stLedger ? Number(lastRow(stLedger).current_value) || 0
        : stEntries.length ? Number(stEntries[stEntries.length - 1].current_value) || 0 : 0;
    const tdVal = tdLedger ? Number(lastRow(tdLedger).current_value) || 0
        : tdEntries.length ? Number(tdEntries[tdEntries.length - 1].current_value) || 0 : 0;
    const total = mfVal + stVal + tdVal;

    const mfInv = mfLedger ? sumField(mfLedger, 'installment_amount') : sumField(mfEntries, 'installment_amount');
    const stInv = stLedger ? sumField(stLedger, 'installment_amount', 'new_share_purchases') : sumField(stEntries, 'installment_amount', 'new_share_purchases');
    const tdInv = tdLedger ? sumField(tdLedger, 'installment_amount') : sumField(tdEntries, 'installment_amount');
    const totalInv = mfInv + stInv + tdInv;
    const pnl = total - totalInv;

    const mfEst = !mfLedger && mfEntries.length > 0;
    const stEst = !stLedger && stEntries.length > 0;
    const tdEst = !tdLedger && tdEntries.length > 0;
    const estimatedAny = mfEst || stEst || tdEst;

    // Edited-since-calculation: live rows no longer match the snapshot
    // stored with the result (autosave persists every keystroke, so the
    // store always holds the newest edits, never the calc-time rows).
    const tdApyLive = ledgers['term-deposits']?.apy;
    const mfEdited = ledgers.results?.['mutual-funds']?.calcSnapshot != null
        && calcSnapshot('mutual-funds', mfEntries) !== ledgers.results['mutual-funds'].calcSnapshot;
    const stEdited = ledgers.results?.stocks?.calcSnapshot != null
        && calcSnapshot('stocks', stEntries) !== ledgers.results.stocks.calcSnapshot;
    const tdEdited = ledgers.results?.['term-deposits']?.calcSnapshot != null
        && calcSnapshot('term-deposits', tdEntries, tdApyLive) !== ledgers.results['term-deposits'].calcSnapshot;
    const editedAny = mfEdited || stEdited || tdEdited;
    const editedText = t(locale, 'overview.edited');

    const stDiv = stLedger ? sumField(stLedger, 'dividends') : null;
    const tdApy = typeof ledgers.results?.['term-deposits']?.summary?.apy === 'number'
        ? ledgers.results['term-deposits'].summary.apy : null;

    // Term-deposit interest preview (monthly + next 12 months, net of tax).
    const tdSummary = ledgers.results?.['term-deposits']?.summary;
    let tdInterest = null;
    if (tdLedger && tdSummary && typeof tdSummary.monthly_rate === 'number') {
        const port = buildPortfolioInterest(tdLedger, tdSummary.monthly_rate, settings.taxRate ?? 0.2);
        const currentMonth = todayIso().slice(0, 7);
        const next12 = port.months.filter(m => m.month >= currentMonth).slice(0, 12);
        tdInterest = {
            month: Number(lastRow(tdLedger)?.prorated_interest) || 0,
            next12Net: next12.reduce((s, m) => s + m.net, 0),
            nextMaturity: tdSummary.next_maturity_date,
        };
    }

    const calcTimes = [
        ledgers.results?.['mutual-funds']?.calculatedAt,
        ledgers.results?.stocks?.calculatedAt,
        ledgers.results?.['term-deposits']?.calculatedAt,
    ].filter(Boolean);
    const latestCalc = calcTimes.length ? calcTimes.sort().pop() : null;

    // Value-weighted XIRR across asset classes that have a calculated result.
    const parts = [
        { value: mfVal, xirr: ledgers.results?.['mutual-funds']?.summary?.xirr },
        { value: stVal, xirr: ledgers.results?.stocks?.summary?.xirr },
        { value: tdVal, xirr: null },
    ].filter(p => p.value > 0 && typeof p.xirr === 'number');
    const wSum = parts.reduce((s, p) => s + p.value, 0);
    const weightedXirr = wSum > 0 ? parts.reduce((s, p) => s + p.xirr * p.value, 0) / wSum : null;

    // Union timeline for the trend chart.
    const mfCum = cumulativeByDate(mfEntries, false);
    const stCum = cumulativeByDate(stEntries, true);
    const tdCum = cumulativeByDate(tdEntries, false);
    const dates = [...new Set([...mfCum, ...stCum, ...tdCum].map(r => r.date))].sort();
    function lastAt(cum, date) {
        let out = null;
        for (const r of cum) { if (r.date <= date) out = r; }
        return out;
    }
    const investedSeries = dates.map(d =>
        (lastAt(mfCum, d)?.invested || 0) + (lastAt(stCum, d)?.invested || 0) + (lastAt(tdCum, d)?.invested || 0));
    const valueSeries = dates.map(d =>
        (lastAt(mfCum, d)?.value || 0) + (lastAt(stCum, d)?.value || 0) + (lastAt(tdCum, d)?.value || 0));
    const monthlyAvg = dates.length >= 2 && totalInv > 0 ? totalInv / Math.max(dates.length - 1, 1) : 0;

    // Cash-flow adjusted monthly returns + time-weighted return (chain-linked,
    // annualized over the entry window) — same formulas as Vue useTwr/useMonthlyReturns.
    const monthly = buildMonthlyReturns({
        'mutual-funds': mfEntries,
        stocks: stEntries,
        'term-deposits': tdEntries,
    });
    const twr = portfolioTwr(monthly);
    // Benchmark input: growth of 100 chain-linked from cash-flow adjusted
    // monthly returns. Raw value would count new deposits as "performance"
    // and draw the portfolio 38x above the index.
    let growth = 100;
    const growthSeries = monthly.months.map((_, i) => {
        const r = monthly.portfolio[i];
        if (i > 0 && typeof r === 'number' && Number.isFinite(r)) growth *= 1 + r;
        return growth;
    });

    const go = (e, to) => followLink(e, localize(to, settings.locale));
    function loadDemo() {
        try { localStorage.removeItem('beruang.ledgers'); } catch {}
        window.location.reload();
    }

    // Clearing the sample keeps an undo (raw stored string, may be absent).
    function clearSample() {
        const before = localStorage.getItem('beruang.ledgers');
        saveLedgers(emptyLedgers(ledgers['term-deposits']?.apy ?? 0.06));
        setLedgers(loadLedgers());
        undo.offer(t(locale, 'overview.sampleCleared'), () => {
            if (before == null) localStorage.removeItem('beruang.ledgers'); else localStorage.setItem('beruang.ledgers', before);
            setLedgers(loadLedgers());
        });
    }
    const sample = isSampleLedgers(ledgers);

    const hasData = total > 0 || totalInv > 0;
    if (!hasData) {
        return html`<div>
            <div class="card">
                <h1 style="font-size:var(--fs-xl); margin:0 0 4px">${t(locale, 'nav.portfolio')}</h1>
                <p class="muted">${t(locale, 'overview.noData')}</p>
                <p class="empty-actions">
                    <a class="btn-link" href="/kalkulator/reksa-dana" onClick=${e=>go(e,'/kalkulator/reksa-dana')}>${t(locale, 'overview.addFirstAsset')}</a>
                    <button class="btn-ghost" onClick=${loadDemo}>${t(locale, 'overview.loadDemo')}</button>
                </p>
                <p class="muted" style="font-size:var(--fs-sm)">${t(locale, 'overview.emptyHint')}</p>
            </div>
            <${UndoBar} undo=${undo} locale=${locale} />
            <${PortfolioIo} settings=${settings} />
        </div>`;
    }

    const provenance = [
        dates.length ? t(locale, 'overview.dataWindow', { from: formatDate(dates[0], locale), to: formatDate(dates[dates.length - 1], locale) }) : null,
        latestCalc ? t(locale, 'overview.calculatedAt', { time: new Date(latestCalc).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) }) : null,
        estimatedAny ? t(locale, 'overview.estimated') : null,
        editedAny ? editedText : null,
    ].filter(Boolean).join(' · ');

    const attention = [
        mfEdited || mfEst ? { name: t(locale, 'nav.mutualFunds'), to: '/kalkulator/reksa-dana', edited: mfEdited } : null,
        stEdited || stEst ? { name: t(locale, 'nav.stocks'), to: '/kalkulator/saham', edited: stEdited } : null,
        tdEdited || tdEst ? { name: t(locale, 'nav.termDeposits'), to: '/kalkulator/deposito', edited: tdEdited } : null,
    ].filter(Boolean);
    const editedNames = attention.filter(a => a.edited).map(a => a.name).join(', ');
    const estimatedNames = attention.filter(a => !a.edited).map(a => a.name).join(', ');

    return html`<div>
        <div class="card">
            <h1 style="font-size:var(--fs-xl); margin:0 0 4px">${t(locale, 'nav.portfolio')}</h1>
            <p class="muted">${t(locale, 'overview.subtitle')}</p>
            ${sample && html`<div class="attention-panel" role="note">
                <div><strong>${t(locale, 'overview.sampleTitle')}</strong> <span class="muted">${t(locale, 'overview.sampleBody')}</span></div>
                <div class="attention-panel__actions"><button class="btn-ghost btn-sm" onClick=${clearSample}>${t(locale, 'overview.sampleClear')}</button></div>
            </div>`}
            ${provenance && html`<p class="muted" style="font-size:var(--fs-sm)">${provenance}</p>`}
            ${attention.length > 0 && html`<div class="attention-panel" role="status">
                <div>
                    <strong>${t(locale, 'overview.attentionTitle')}</strong>
                    ${editedNames && html`<span class="muted"> ${t(locale, 'overview.attentionEdited', { assets: editedNames })}</span>`}
                    ${estimatedNames && html`<span class="muted"> ${t(locale, 'overview.attentionEstimated', { assets: estimatedNames })}</span>`}
                </div>
                <div class="attention-panel__actions">
                    ${attention.map(a => html`<a href=${a.to} onClick=${e=>go(e,a.to)}>${t(locale, 'overview.attentionAction', { asset: a.name })}</a>`)}
                </div>
            </div>`}
            <div class="summary-cards">
                <div class="card"><div class="smallcaps">${t(locale, 'overview.totalInvested')} <${InfoTip} locale=${locale} tipKey="glossary.capitalInvested" /></div><div class="amount">${formatCurrency(totalInv, locale, settings.currency)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'overview.totalValue')}</div><div class="amount">${formatCurrency(total, locale, settings.currency)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'overview.totalPnl')} <${InfoTip} locale=${locale} tipKey="glossary.pnl" /></div><div class="amount">${formatCurrency(pnl, locale, settings.currency)}</div><div style="margin-top:6px"><span class=${pnl >= 0 ? 'pill-up' : 'pill-down'}>${pnl >= 0 ? '▲ ' : '▼ '}${totalInv ? formatPercent(pnl / totalInv, locale) : '-'}</span></div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'overview.weightedXirr')} <${InfoTip} locale=${locale} tipKey=${weightedXirr != null ? 'glossary.weightedXirr' : 'glossary.apy'} /></div><div class="amount">${weightedXirr != null ? formatRate(weightedXirr, locale) : (tdApy != null && tdVal > 0 ? html`${formatPercent(tdApy, locale)} <span class="kpi-na">APY</span>` : html`<span class="muted kpi-na">${t(locale, 'overview.needsCalc')}</span>`)}</div></div>
                <div class="card"><div class="smallcaps">${t(locale, 'overview.twr')} <${InfoTip} locale=${locale} tipKey="glossary.twr" /></div><div class="amount">${twr.annualized != null ? formatRate(twr.annualized, locale) : html`<span class="muted kpi-na">${t(locale, 'kpi.notEnoughData')}</span>`}</div></div>
            </div>
        </div>
        <${TrendChart} labels=${dates} invested=${investedSeries} values=${valueSeries} settings=${settings} />
        <${MonthlyReturnsTable} monthly=${monthly} settings=${settings} />
        <${BenchmarkPanel} labels=${monthly.months} values=${growthSeries} settings=${settings} />
        <${DonutChart} settings=${settings} series=${[
            { label: t(locale, 'nav.mutualFunds'), value: mfVal, color: ASSET_COLORS['mutual-funds'] },
            { label: t(locale, 'nav.stocks'), value: stVal, color: ASSET_COLORS.stocks },
            { label: t(locale, 'nav.termDeposits'), value: tdVal, color: ASSET_COLORS['term-deposits'] },
        ]} />
        ${tdInterest && html`<div class="card">
            <div class="smallcaps"><a href="/kalkulator/deposito" onClick=${e=>go(e,'/kalkulator/deposito')}>${t(locale, 'overview.depositInterestTitle')}</a></div>
            <div class="summary-cards" style="margin:10px 0 0">
                <div class="card" style="margin:0"><div class="smallcaps">${t(locale, 'overview.depositMonthlyInterest')}</div><div class="amount amount--sm">${formatCurrency(tdInterest.month, locale, settings.currency)}</div></div>
                <div class="card" style="margin:0"><div class="smallcaps">${t(locale, 'overview.depositNext12')}</div><div class="amount amount--sm">${formatCurrency(tdInterest.next12Net, locale, settings.currency)}</div></div>
                <div class="card" style="margin:0"><div class="smallcaps">${t(locale, 'overview.depositNextMaturity')}</div><div class="amount amount--sm">${tdInterest.nextMaturity || '-'}</div></div>
            </div>
        </div>`}
        <h2 class="smallcaps section-label">${t(locale, 'overview.perAsset')} <${InfoTip} locale=${locale} tipKey="glossary.roi" /></h2>
        <div class="summary-cards">
            ${[
                { label: t(locale, 'nav.mutualFunds'), to: '/kalkulator/reksa-dana', value: mfVal, invested: mfInv, extra: mfEdited ? editedText : (mfEst ? t(locale, 'overview.estimated') : null) },
                { label: t(locale, 'nav.stocks'), to: '/kalkulator/saham', value: stVal, invested: stInv, div: stDiv, extra: stEdited ? editedText : (stEst ? t(locale, 'overview.estimated') : null) },
                { label: t(locale, 'nav.termDeposits'), to: '/kalkulator/deposito', value: tdVal, invested: tdInv, extra: tdEdited ? editedText : (tdEst ? t(locale, 'overview.estimated') : null) },
            ].map(a => {
                const roi = a.invested > 0 ? (a.value - a.invested) / a.invested : null;
                return html`<div class="card"><div class="smallcaps"><a href=${a.to} onClick=${e=>go(e,a.to)}>${a.label}</a></div><div class="amount">${formatCurrency(a.value, settings.locale, settings.currency)}</div><div class="asset-roi"><span class="muted">${t(locale, 'overview.returnLabel')}</span> ${roi != null ? formatPercent(roi, settings.locale) : '-'}</div><div class="muted" style="font-size:var(--fs-sm)">${t(locale, 'overview.invested')} ${formatCurrency(a.invested, settings.locale, settings.currency)}</div>${a.div != null && a.div > 0 ? html`<div class="muted" style="font-size:var(--fs-sm)">${t(locale, 'column.dividends')}: ${formatCurrency(a.div, settings.locale, settings.currency)}</div>` : ''}${a.extra ? html`<div class="muted" style="font-size:var(--fs-sm)">⚠ ${a.extra}</div>` : ''}</div>`;
            })}
        </div>
        <${GoalsPanel} settings=${settings} totalValue=${total} monthlyAvg=${monthlyAvg} />
        <${PortfolioIo} settings=${settings} />
    </div>`;
}
