import { html } from '../vendor/preact-htm-signals.js';
import { formatCurrency, formatPercent, formatRate, formatDate } from '../utils.js';
import { t } from '../i18n.js';

// `stack` turns each row into a labelled card on phones (wide tables).
export function LedgerTable({ rows, settings, columns, stack }) {
    const locale = settings.locale;
    if (!rows || !rows.length) return html`<p class="muted">${t(locale, 'ledger.empty')}</p>`;
    return html`<div class=${stack ? 'ledger-table-wrap ledger-table--stack' : 'ledger-table-wrap'}><table>
        <thead><tr>${columns.map(c=> html`<th scope="col" class=${c.fmt ? 'num' : null}>${c.label}</th>`)}</tr></thead>
        <tbody>
            ${rows.map(r=> html`<tr>
                ${columns.map(c=>{
                    const v = r[c.key];
                    const text = v == null ? '-'
                        : c.fmt === 'currency' ? formatCurrency(v, settings.locale, settings.currency)
                        : c.fmt === 'percent' ? (c.key === 'xirr' ? formatRate(v, settings.locale) : formatPercent(v, settings.locale))
                        : c.key === 'date' || c.key.endsWith('_date') ? formatDate(v, settings.locale) : String(v);
                    return html`<td class=${c.fmt ? 'num' : null} data-label=${c.label}>${text}</td>`;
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
        xirr: 'kpi.latestXirr', roi: 'glossary.roi', estimated_annual_dividend: 'kpi.latestAnnualDividend',
        estimated_monthly_dividend: 'kpi.latestMonthlyDividend',
        ending_value: 'summary.endingValue', total_installments: 'summary.totalInstallments', total_contribution: 'summary.totalContribution',
    };
    // Null figures (e.g. dividend estimates with no yield entered) are
    // dropped rather than shown as a bare dash.
    const entries = Object.entries(summary).filter(([k, v]) => !omit.includes(k) && v != null);
    if (!entries.length) return html``;
    return html`<div class="summary-cards">
        ${entries.map(([k,v])=> {
            const isPct = ['xirr','roi','dividend_yield'].includes(k);
            const isDate = k.includes('date');
            const display = v==null ? '-' : isDate ? formatDate(v, settings.locale) : k === 'xirr' ? formatRate(v, settings.locale) : isPct ? formatPercent(v, settings.locale) : typeof v==='number' ? formatCurrency(v, settings.locale, settings.currency) : String(v);
            const label = labels[k] ? t(settings.locale, labels[k]) : k.replaceAll('_', ' ');
            return html`<div class="card"><div class="smallcaps">${label}</div><div class="amount amount--sm">${display}</div></div>`;
        })}
    </div>`;
}
