import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';
import { formatCellValue } from '../utils.js';
import { chainLink, annualize } from '../finance.js';
import { InfoTip } from './InfoTip.js';

// Port of the legacy Vue LatestMomentumKpi: "This Month Update"
// strip built from the latest result-ledger row + summary.
export function MomentumKpi({ ledger, summary, asset, settings }) {
    const rows = Array.isArray(ledger) ? ledger : [];
    const latest = rows.length ? rows[rows.length - 1] : null;
    if (!latest) return html``;
    const locale = settings.locale;
    const currency = settings.currency;
    const fmt = (key, value) => formatCellValue(key, value, locale, currency);

    const returns = rows.map((row) => {
        return typeof row.mom_return === 'number' ? row.mom_return : null;
    });
    const twr = annualize(chainLink(returns), rows[0]?.date, rows[rows.length - 1]?.date);
    const sum = summary || {};
    const dateLabel = t(locale, 'kpi.latestEntryDate');
    // A dash with no reason reads as broken; say what is missing instead.
    const twrText = twr == null ? html`<span class="muted kpi-na">${t(locale, 'kpi.notEnoughData')}</span>` : fmt('xirr', twr);

    let cards;
    if (asset === 'stocks') {
        cards = [
            { label: dateLabel, value: fmt('date', latest.date) },
            { label: t(locale, 'kpi.latestMom'), value: fmt('mom_return', latest.mom_return), hint: 'glossary.moM' },
            { label: t(locale, 'kpi.latestRoi'), value: fmt('roi', sum.roi), hint: 'glossary.roi' },
            { label: t(locale, 'kpi.latestXirr'), value: fmt('xirr', sum.xirr), hint: 'glossary.xirr' },
            ...(sum.estimated_annual_dividend != null ? [{ label: t(locale, 'kpi.latestAnnualDividend'), value: fmt('estimated_annual_dividend', sum.estimated_annual_dividend), hint: 'glossary.dividendYield' }] : []),
            { label: t(locale, 'kpi.latestTwr'), value: twrText, hint: 'glossary.twr' },
        ];
    } else {
        cards = [
            { label: dateLabel, value: fmt('date', latest.date) },
            { label: t(locale, 'kpi.latestMom'), value: fmt('mom_return', latest.mom_return), hint: 'glossary.moM' },
            { label: t(locale, 'kpi.latestXirr'), value: fmt('xirr', sum.xirr), hint: 'glossary.xirr' },
            { label: t(locale, 'kpi.latestTwr'), value: twrText, hint: 'glossary.twr' },
        ];
    }

    // A yearly rate from a few weeks of data is a projection, not a result.
    const days = Math.round((Date.parse(latest.date) - Date.parse(rows[0].date)) / 86400000);
    return html`<section class="card">
        <h3 class="smallcaps kpi-strip__title">${t(locale, 'kpi.thisMonthUpdate')}</h3>
        <div class="kpi-strip">
            ${cards.map(c => html`<article class="kpi-strip__item">
                <p class="smallcaps">${c.label} ${c.hint ? html`<${InfoTip} locale=${locale} tipKey=${c.hint} />` : ''}</p>
                <p class="kpi-strip__value">${c.value}</p>
            </article>`)}
        </div>
        ${days > 0 && days < 365 && html`<p class="muted card-note">${t(locale, 'kpi.shortPeriod', { days })}</p>`}
    </section>`;
}
