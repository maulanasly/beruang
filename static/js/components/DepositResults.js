import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';
import { formatCurrency, formatPercentShort, formatDate } from '../utils.js';
import { monthRows } from '../deposits.js';
import { download, toCsv } from '../ledgerIo.js';
import { MiniBars } from './HomeVisuals.js';
import { LedgerTable } from './AssetForm.js';

const CHIP = {
    active: 'background:var(--chip-success-bg); color:var(--chip-success-fg)',
    matured: 'background:var(--chip-danger-bg); color:var(--chip-danger-fg)',
};

/** Everything below the form: totals, each deposit, months, renewals. */
export function DepositResults({ result, settings, onRollover }) {
    const locale = settings.locale;
    const cc = (v) => formatCurrency(v, locale, settings.currency);
    const tr = (key, params) => t(locale, `deposit.${key}`, params);
    const { summary: s, deposits, months, renewals } = result;
    const monthName = (m) => formatDate(`${m}-01`, locale, { month: 'short', year: 'numeric' });
    const tax = formatPercentShort(s.tax_rate, locale);

    const timing = (d) => {
        if (d.status === 'upcoming') return tr('startsOn', { date: formatDate(d.date, locale) });
        if (d.days_to_maturity > 0) return tr('daysLeft', { days: d.days_to_maturity });
        return d.days_to_maturity === 0 ? tr('maturesToday') : tr('maturedDaysAgo', { days: -d.days_to_maturity });
    };
    const cards = [
        [tr('valueNow'), cc(s.current_value), tr('valueNowSub', { invested: cc(s.invested) })],
        [tr('interestToDate'), cc(s.interest_to_date_net)],
        [tr('thisMonth'), cc(s.interest_this_month_net)],
        [tr('next12'), cc(s.interest_next_12_net), tr('next12Sub')],
        [tr('nextMaturity'), s.next_maturity_date ? formatDate(s.next_maturity_date, locale) : '-'],
    ];

    return html`<div>
        <section class="card">
            <div class="smallcaps">${tr('summaryTitle', { date: formatDate(s.as_of, locale) })}</div>
            <p class="muted" style="font-size:var(--fs-sm); margin:4px 0 0">${s.tax_free ? tr('taxFree') : tr('afterTax', { tax })}</p>
            <div class="summary-cards" style="margin:10px 0 0">
                ${cards.map(([label, value, sub]) => html`<div class="card" style="margin:0"><div class="smallcaps">${label}</div><div class="amount amount--sm">${value}</div>
                    ${sub && html`<div class="muted" style="font-size:var(--fs-xs)">${sub}</div>`}</div>`)}
            </div>
        </section>
        <section class="card">
            <div class="smallcaps" style="margin-bottom:8px">${tr('eachTitle')}</div>
            ${deposits.map(d => html`<div class="deposit-row">
                <div class="deposit-row__head">
                    <span><strong>${cc(d.amount)}</strong> <span class="muted">${tr('terms', { rate: formatPercentShort(d.annual_rate, locale), months: d.term_months })}</span></span>
                    <span class="deposit-chip" style=${CHIP[d.status] || 'background:var(--surface); color:var(--muted)'}>${tr(`status_${d.status}`)}</span>
                </div>
                <dl class="deposit-facts">
                    <div><dt>${t(locale, 'form.maturityDate')}</dt><dd>${formatDate(d.maturity_date, locale)}<small class="muted">${timing(d)}</small></dd></div>
                    <div><dt>${tr('interestNet')}</dt><dd>${cc(d.interest_net)}<small class="muted">${d.tax > 0 ? tr('taxLine', { gross: cc(d.interest_gross), tax: cc(d.tax) }) : tr('noTax')}</small></dd></div>
                    <div><dt>${tr('maturityValue')}</dt><dd>${cc(d.maturity_value)}</dd></div>
                    <div><dt>${tr('accrued')}</dt><dd>${cc(d.accrued_net)}</dd></div>
                </dl>
                ${d.status === 'matured' && onRollover && html`<div style="margin-top:8px"><button class="btn-sm" onClick=${() => onRollover(d)}>${tr('rolloverAction', { amount: cc(d.maturity_value) })}</button></div>`}
            </div>`)}
        </section>
        ${renewals.length > 0 && html`<section class="card">
            <div class="smallcaps">${tr('renewTitle')}</div>
            <p class="muted" style="font-size:var(--fs-sm); margin:4px 0 0">${tr('renewBody')}</p>
            <div class="summary-cards" style="margin:10px 0 0">
                ${renewals.map(r => html`<div class="card" style="margin:0"><div class="smallcaps">${tr('renewYears', { n: r.years })}</div><div class="amount amount--sm">${cc(r.value)}</div>
                    <div class="muted" style="font-size:var(--fs-xs)">${tr('renewInterest', { interest: cc(r.interest_net) })}</div></div>`)}
            </div>
        </section>`}
        ${months.length > 0 && html`<section class="card">
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; justify-content:space-between">
                <div class="smallcaps">${tr('monthsTitle')}</div>
                <div style="display:flex; gap:8px; flex-wrap:wrap">${[[false, 'io.exportCsv', ''], [true, 'io.exportExcelId', '-excel']].map(([excelId, label, suffix]) => html`<button class="btn-ghost btn-sm"
                    onClick=${() => download(`term-deposit-interest${suffix}.csv`, toCsv(monthRows(months), col => col > 0, excelId), 'text/csv;charset=utf-8')}>${t(locale, label)}</button>`)}</div>
            </div>
            <${MiniBars} values=${months.map(m => m.net)} titles=${months.map(m => `${monthName(m.month)}: ${cc(m.net)}`)} color="var(--chart-blue)" w=${640} h=${120} />
            <details><summary>${tr('monthsTable')}</summary>
                <div class="ev-table"><${LedgerTable} rows=${months.map(m => ({ ...m, month: monthName(m.month) }))} settings=${settings} columns=${[
                    { key: 'month', label: tr('month') },
                    { key: 'gross', label: tr('gross'), fmt: 'currency' },
                    { key: 'net', label: tr('net'), fmt: 'currency' },
                    { key: 'cumulative_net', label: tr('cumulativeNet'), fmt: 'currency' },
                ]} /></div>
            </details>
        </section>`}
        <p class="muted" style="font-size:var(--fs-sm)">${tr('method')}</p>
    </div>`;
}
