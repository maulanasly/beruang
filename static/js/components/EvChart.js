import { html } from '../vendor/preact-htm-signals.js';
import { useChartWidth } from '../chartWidth.js';
import { t } from '../i18n.js';
import { formatCurrency, formatCompactCurrency } from '../utils.js';

// Zero-dependency SVG chart: cumulative cost of owning each car per year
// (price + energy + service + tax), with a marker where the totals cross.
// With `net`, a dashed step after the last year shows the cost once sold.
// Same SVG pattern as RentBuyChart.js (no npm). The y-axis starts near the
// lower purchase price, not zero: both lines begin at ~car price, and a
// zero baseline would squash the part that matters (the gap) into a sliver.
export function EvChart({ cumulative, crossMonth, net, settings }) {
    const chartW = useChartWidth();
    const locale = settings.locale;
    const rows = Array.isArray(cumulative) ? cumulative : [];
    if (rows.length < 2) return html``;

    const ice = rows.map(r => Number(r.cum_ice) || 0);
    const ev = rows.map(r => Number(r.cum_ev) || 0);
    const iceLabel = t(locale, 'ev.chartIce');
    const evLabel = t(locale, 'ev.chartEv');

    const w = chartW, h = 220, padL = 56, padR = 14, padT = 12, padB = 28;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const hi = Math.max(...ice, ...ev, 1);
    const loRaw = Math.min(...ice, ...ev, ...(net ? [net.ice, net.ev] : []));
    const lo = Math.max(0, loRaw - (hi - loRaw) * 0.08);
    const span = Math.max(hi - lo, 1);
    const last = rows.length - 1;
    const end = net ? last * 1.12 : last;
    const x = i => padL + (i / end) * plotW;
    const y = v => padT + plotH - ((v - lo) / span) * plotH;
    const line = arr => arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const ticks = 4;
    const yTicks = Array.from({ length: ticks + 1 }, (_, i) => lo + (span * i) / ticks);
    // Locale-aware compact ticks: "M" means miliar (1e9) in id-ID, so a
    // hand-rolled "625M" would misread as billions there ("626 jt" instead).
    const tickFmt = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
    const fmtTick = v => tickFmt.format(v);

    // The crossing month sits between yearly points; interpolate its spot.
    let cross = null;
    if (Number.isFinite(crossMonth) && crossMonth > 0) {
        const yearFloat = crossMonth / 12;
        const i = Math.min(Math.floor(yearFloat), rows.length - 2);
        const frac = Math.min(Math.max(yearFloat - i, 0), 1);
        const iceI = ice[i] + (ice[i + 1] - ice[i]) * frac;
        const evI = ev[i] + (ev[i + 1] - ev[i]) * frac;
        cross = { x: x(i + frac), y: y((iceI + evI) / 2) };
    }

    const every = Math.ceil(rows.length / 6);
    const finalIce = net ? net.ice : ice[last], finalEv = net ? net.ev : ev[last];
    const sale = (from, to, color) => html`<g>
        <line x1=${x(last)} y1=${y(from)} x2=${x(end)} y2=${y(to)} style=${`stroke:var(${color})`} stroke-width="1.5" stroke-dasharray="4 3" />
        <circle cx=${x(end)} cy=${y(to)} r="3.5" style=${`fill:var(${color})`} />
    </g>`;
    const svgLabel = `${t(locale, 'ev.chartTitle')}: ${iceLabel} vs ${evLabel}`;
    const cc = v => formatCompactCurrency(v, locale, settings.currency);
    const full = v => formatCurrency(v, locale, settings.currency);
    return html`<div class="card">
        <h3 class="smallcaps card-title">${t(locale, 'ev.chartTitle')}</h3>
        <svg viewBox="0 0 ${w} ${h}" width="100%" class="chart-svg" role="img" aria-label=${svgLabel} style="background:var(--surface);border:1px solid var(--hairline);border-radius:10px; margin-top:8px">
            <title>${svgLabel}</title>
            ${yTicks.map(v => html`<g>
                <line x1=${padL} y1=${y(v)} x2=${w - padR} y2=${y(v)} style="stroke:var(--chart-grid)" stroke-width="1" stroke-dasharray="3 4" />
                <text x=${padL - 6} y=${y(v) + 3} font-size="9" text-anchor="end" style="fill:var(--chart-tick)" font-family="monospace">${fmtTick(v)}</text>
            </g>`)}
            ${cross && html`<line x1=${cross.x} y1=${padT} x2=${cross.x} y2=${padT + plotH} style="stroke:var(--chart-tick)" stroke-width="1" stroke-dasharray="4 3" />`}
            <path d=${line(ice)} fill="none" style="stroke:var(--chart-orange)" stroke-width="2" />
            <path d=${line(ev)} fill="none" style="stroke:var(--chart-blue)" stroke-width="2" />
            ${net && html`${sale(ice[last], net.ice, '--chart-orange')}${sale(ev[last], net.ev, '--chart-blue')}
                <text x=${w - 4} y=${h - 8} font-size="9" text-anchor="end" style="fill:var(--chart-tick)">${t(locale, 'ev.chartSold')}</text>`}
            ${cross && html`<circle cx=${cross.x} cy=${cross.y} r="4.5" style="fill:var(--ink);stroke:var(--surface)" stroke-width="2" />`}
            ${rows.map((r, i) => i % every === 0
                ? html`<text x=${x(i)} y=${h - 8} font-size="9" text-anchor="middle" style="fill:var(--chart-tick)">${t(locale, 'ev.chartYear', { year: r.year })}</text>`
                : '')}
        </svg>
        <div class="muted chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:var(--chart-orange)"></span>${iceLabel} <span class="num" title=${full(finalIce)}>${cc(finalIce)}</span></span>
            <span class="legend-item"><span class="legend-swatch" style="background:var(--chart-blue)"></span>${evLabel} <span class="num" title=${full(finalEv)}>${cc(finalEv)}</span></span>
        </div>
    </div>`;
}
