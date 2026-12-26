import { html } from '../vendor/preact-htm-signals.js';
import { useChartWidth } from '../chartWidth.js';
import { t } from '../i18n.js';
import { formatCurrency, formatCompactCurrency } from '../utils.js';

// Zero-dependency SVG chart: cumulative cost of owning each car per year
// (price + energy + service + tax), with a marker where the totals cross.
// Same SVG pattern as RentBuyChart.js (no npm). The y-axis starts near the
// lower purchase price, not zero: both lines begin at ~car price, and a
// zero baseline would squash the part that matters (the gap) into a sliver.
export function EvChart({ cumulative, crossMonth, settings }) {
    const chartW = useChartWidth();
    const locale = settings.locale;
    const rows = Array.isArray(cumulative) ? cumulative : [];
    if (rows.length < 2) return html``;

    const ice = rows.map(r => Number(r.cum_ice) || 0);
    const ev = rows.map(r => Number(r.cum_ev) || 0);
    const iceLabel = t(locale, 'ev.chartIce');
    const evLabel = t(locale, 'ev.chartEv');

    const w = chartW, h = 220, padL = 56, padR = 12, padT = 12, padB = 28;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const hi = Math.max(...ice, ...ev, 1);
    const loRaw = Math.min(...ice, ...ev);
    const lo = Math.max(0, loRaw - (hi - loRaw) * 0.08);
    const span = Math.max(hi - lo, 1);
    const x = i => padL + (i / Math.max(rows.length - 1, 1)) * plotW;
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
        cross = { x: padL + ((i + frac) / Math.max(rows.length - 1, 1)) * plotW, y: y((iceI + evI) / 2) };
    }

    const last = rows.length - 1;
    const svgLabel = `${t(locale, 'ev.chartTitle')}: ${iceLabel} vs ${evLabel}`;
    const cc = v => formatCompactCurrency(v, locale, settings.currency);
    const full = v => formatCurrency(v, locale, settings.currency);
    return html`<div class="card">
        <div class="smallcaps">${t(locale, 'ev.chartTitle')}</div>
        <svg viewBox="0 0 ${w} ${h}" width="100%" class="chart-svg" role="img" aria-label=${svgLabel} style="background:var(--surface);border:1px solid var(--hairline);border-radius:10px; margin-top:8px">
            <title>${svgLabel}</title>
            ${yTicks.map(v => html`<g>
                <line x1=${padL} y1=${y(v)} x2=${w - padR} y2=${y(v)} style="stroke:var(--chart-grid)" stroke-width="1" stroke-dasharray="3 4" />
                <text x=${padL - 6} y=${y(v) + 3} font-size="9" text-anchor="end" style="fill:var(--chart-tick)" font-family="monospace">${fmtTick(v)}</text>
            </g>`)}
            ${cross && html`<line x1=${cross.x} y1=${padT} x2=${cross.x} y2=${padT + plotH} style="stroke:var(--chart-tick)" stroke-width="1" stroke-dasharray="4 3" />`}
            <path d=${line(ice)} fill="none" style="stroke:var(--chart-orange)" stroke-width="2" />
            <path d=${line(ev)} fill="none" style="stroke:var(--chart-blue)" stroke-width="2" />
            ${cross && html`<circle cx=${cross.x} cy=${cross.y} r="4.5" style="fill:var(--ink);stroke:var(--surface)" stroke-width="2" />`}
            ${rows.map((r, i) => i % 3 === 0
                ? html`<text x=${x(i)} y=${h - 8} font-size="9" text-anchor="middle" style="fill:var(--chart-tick)">${t(locale, 'ev.chartYear', { year: r.year })}</text>`
                : '')}
        </svg>
        <div class="muted chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:var(--chart-orange)"></span>${iceLabel} <span class="num" title=${full(ice[last])}>${cc(ice[last])}</span></span>
            <span class="legend-item"><span class="legend-swatch" style="background:var(--chart-blue)"></span>${evLabel} <span class="num" title=${full(ev[last])}>${cc(ev[last])}</span></span>
        </div>
    </div>`;
}
