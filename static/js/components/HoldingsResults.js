import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';
import { formatDate } from '../utils.js';
import { LedgerTable, SummaryCards } from './AssetForm.js';
import { MomentumKpi } from './MomentumKpi.js';
import { AssetChart } from './AssetChart.js';

// Results shared by the fund and stock pages.
export function HoldingsResults({ result, asset, settings }) {
    const locale = settings.locale;
    const { summary: s, holdings, ledger } = result;
    const stocks = asset === 'stocks';
    const used = (key) => ledger.some(r => r[key] > 0);
    const label = (h) => h.name || t(locale, stocks ? 'holdings.allStocks' : 'holdings.allFunds');
    const money = (key, text) => ({ key, label: t(locale, text), fmt: 'currency' });
    const inLabel = stocks ? 'column.buy' : 'column.installment';
    const outLabel = stocks ? 'column.sell' : 'column.withdrawal';
    const started = holdings.filter(h => h.started_with_value);
    const gaps = holdings.filter(h => h.first_row_gap);
    return html`
        ${gaps.length > 0 && html`<div class="card attention-panel" role="note"><span>${t(locale, 'holdings.firstRowGap', { names: gaps.map(label).join(', '), field: t(locale, stocks ? 'form.buy' : 'form.installmentAmount') })}</span></div>`}
        <${MomentumKpi} ledger=${ledger} summary=${s} settings=${settings} />
        <${AssetChart} ledger=${ledger} settings=${settings} />
        <h3 class="smallcaps section-label">${t(locale, 'common.summary')}</h3>
        <${SummaryCards} settings=${settings} summary=${{
            invested: s.invested,
            withdrawn: s.withdrawn || null,
            dividends: s.dividends || null,
            ending_value: s.ending_value,
            profit: s.profit,
        }} />
        ${started.length > 0 && html`<p class="muted card-note">${t(locale, 'holdings.startedWithValue', { names: started.map(h => `${label(h)} (${formatDate(h.start_date, locale)})`).join(', ') })}</p>`}
        ${holdings.length > 1 && html`<h3 class="smallcaps section-label">${t(locale, stocks ? 'holdings.perStock' : 'holdings.perFund')}</h3>
            <${LedgerTable} stack settings=${settings} rows=${holdings.map(h => ({ ...h, name: label(h) }))} columns=${[
                { key: 'name', label: t(locale, stocks ? 'column.stockCode' : 'form.fundName') },
                money('invested', 'holdings.invested'),
                ...(s.withdrawn ? [money('withdrawn', outLabel)] : []),
                ...(s.dividends ? [money('dividends', 'column.dividends')] : []),
                money('ending_value', 'summary.endingValue'),
                { key: 'end_date', label: t(locale, 'holdings.valueDate') },
                money('profit', 'holdings.profit'),
                { key: 'roi', label: t(locale, 'holdings.roi'), fmt: 'percent' },
                { key: 'xirr', label: t(locale, 'holdings.xirr'), fmt: 'percent' },
            ]} />`}
        <h3 class="smallcaps section-label">${t(locale, holdings.length > 1 ? 'holdings.combined' : 'common.ledger')}</h3>
        <${LedgerTable} stack rows=${ledger} settings=${settings} columns=${[
            { key: 'date', label: t(locale, 'column.date') },
            ...(used('opening_value') ? [money('opening_value', 'column.startValue')] : []),
            money('installment_amount', inLabel),
            ...(used('withdrawal') ? [money('withdrawal', outLabel)] : []),
            ...(used('dividends') ? [money('dividends', 'column.dividends')] : []),
            money('current_value', 'column.currentValue'),
            { key: 'mom_return', label: t(locale, 'column.momReturn'), fmt: 'percent' },
        ]} />`;
}
