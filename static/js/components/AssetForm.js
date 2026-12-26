import { html } from '../vendor/preact-htm-signals.js';
import { formatCurrency, formatPercent, formatRate, formatDate } from '../utils.js';
import { t } from '../i18n.js';

export function LedgerTable({ rows, settings, columns }) {
    const locale = settings.locale;
    if (!rows || !rows.length) return html`<p class="muted">${t(locale, 'ledger.empty')}</p>`;
    return html`<div class="ledger-table-wrap"><table>
        <thead><tr>${columns.map(c=> html`<th scope="col" class=${c.fmt ? 'num' : null}>${c.label}</th>`)}</tr></thead>
        <tbody>
            ${rows.map(r=> html`<tr>
                ${columns.map(c=>{
                    const v = r[c.key];
                    if (v==null) return html`<td class=${c.fmt ? 'num' : null}>-</td>`;
                    if (c.fmt==='currency') return html`<td class="num">${formatCurrency(v, settings.locale, settings.currency)}</td>`;
                    if (c.fmt==='percent') return html`<td class="num">${c.key === 'xirr' ? formatRate(v, settings.locale) : formatPercent(v, settings.locale)}</td>`;
                    if (c.key === 'date' || c.key.endsWith('_date')) return html`<td>${formatDate(v, settings.locale)}</td>`;
                    return html`<td>${String(v)}</td>`;
                })}
            </tr>`)}
        </tbody>
    </table></div>`;
}

// `omit` drops keys the KPI strip above already shows, so a figure never
// appears twice on one results screen.
export function SummaryCards({ summary, settings, omit = [] }) {
    if (!summary) return html``;
    const labels = {
        xirr: 'kpi.latestXirr', roi: 'glossary.roi', apy: 'kpi.currentApy',
        monthly_rate: 'depositMaturity.monthlyRate', estimated_annual_dividend: 'kpi.latestAnnualDividend',
        estimated_monthly_dividend: 'kpi.latestMonthlyDividend', projected_fv_constant_installment: 'depositMaturity.projectedFv',
        ending_value: 'depositMaturity.endingValue', next_maturity_date: 'overview.depositNextMaturity',
        total_installments: 'summary.totalInstallments', total_contribution: 'summary.totalContribution',
        total_accrued_interest: 'depositMaturity.totalAccruedInterest', rollover_value: 'depositMaturity.rolloverValue',
    };
    // Null figures (e.g. dividend estimates with no yield entered) are
    // dropped rather than shown as a bare dash.
    const entries = Object.entries(summary).filter(([k, v]) => !omit.includes(k) && v != null);
    if (!entries.length) return html``;
    return html`<div class="summary-cards">
        ${entries.map(([k,v])=> {
            const isPct = ['xirr','roi','apy','monthly_rate','dividend_yield'].includes(k);
            const isDate = k.includes('date');
            const display = v==null ? '-' : isDate ? formatDate(v, settings.locale) : k === 'xirr' ? formatRate(v, settings.locale) : isPct ? formatPercent(v, settings.locale) : typeof v==='number' ? formatCurrency(v, settings.locale, settings.currency) : String(v);
            const label = labels[k] ? t(settings.locale, labels[k]) : k.replaceAll('_', ' ');
            return html`<div class="card"><div class="smallcaps">${label}</div><div class="amount amount--sm">${display}</div></div>`;
        })}
    </div>`;
}
