import { html } from '../vendor/preact-htm-signals.js';
import { useChartWidth } from '../chartWidth.js';
import { t } from '../i18n.js';
import { formatAxis, monthLabel } from '../utils.js';

// Zero-dependency SVG payoff chart: total remaining balance per month
// under the plan(s) and with regular installments only (dashed). Snowball is
// null when both strategies are the same plan. Shorter series are padded
// with zeros (debt-free); the baseline is cut at twice the plan's length so
// a decades-long one does not squash it. Same SVG pattern as FlatLoanChart.js.
export function DebtChart({ avalanche, snowball, minimum, settings }) {
    const chartW = useChartWidth();
    const locale = settings.locale;
    const a = Array.isArray(avalanche) ? avalanche.map(Number) : [];
    const s = Array.isArray(snowball) ? snowball.map(Number) : [];
    if (a.length < 2) return html``;
    const plan = Math.max(a.length, s.length);
    const m = Array.isArray(minimum) ? minimum.map(Number).slice(0, plan * 2) : [];
    const n = Math.max(plan, m.length);
    const pad = arr => [...arr, ...Array(Math.max(n - arr.length, 0)).fill(0)];
    const av = pad(a);
    const sn = s.length ? pad(s) : null;
    const base = m.length ? pad(m) : null;
    const baseLabel = t(locale, 'debt.minimumOnly');
    const avLabel = t(locale, sn ? 'debt.avalanche' : 'debt.yourPlan');
    const snLabel = t(locale, 'debt.snowball');

    const w = chartW, h = 220, padL = 56, padR = 12, padT = 12, padB = 28;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const max = Math.max(...av, ...(sn || []), ...(base || []), 1);
    const x = i => padL + (i / Math.max(n - 1, 1)) * plotW;
    const y = v => padT + plotH - (Math.max(v, 0) / max) * plotH;
    const line = arr => arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const ticks = 4;
    const yTicks = Array.from({ length: ticks + 1 }, (_, i) => Math.round((max * i) / ticks));
    const fmtTick = v => formatAxis(v, locale);

    const svgLabel = `${t(locale, 'debt.chartTitle')}: ${[avLabel, sn && snLabel, base && baseLabel].filter(Boolean).join(', ')}`;
    return html`<div class="card">
        <h3 class="smallcaps card-title">${t(locale, 'debt.chartTitle')}</h3>
        <svg viewBox="0 0 ${w} ${h}" width="100%" class="chart-svg" role="img" aria-label=${svgLabel} style="background:var(--surface);border:1px solid var(--hairline);border-radius:10px; margin-top:8px">
            <title>${svgLabel}</title>
            ${yTicks.map(v => html`<g>
                <line x1=${padL} y1=${y(v)} x2=${w - padR} y2=${y(v)} style="stroke:var(--chart-grid)" stroke-width="1" stroke-dasharray="3 4" />
                <text x=${padL - 6} y=${y(v) + 3} font-size="9" text-anchor="end" style="fill:var(--chart-tick)" font-family="monospace">${fmtTick(v)}</text>
            </g>`)}
            ${base && html`<path d=${line(base)} fill="none" style="stroke:var(--chart-tick)" stroke-width="1.5" stroke-dasharray="4 3" />`}
            <path d=${line(av)} fill="none" style="stroke:var(--chart-blue)" stroke-width="2" />
            ${sn && html`<path d=${line(sn)} fill="none" style="stroke:var(--chart-orange)" stroke-width="2" />`}
            ${Array.from({ length: n }, (_, i) => i).filter(i => i % Math.ceil(n / 6) === 0)
                .map(i => html`<text x=${x(i)} y=${h - 8} font-size="9" text-anchor="middle" style="fill:var(--chart-tick)">${monthLabel(i, locale)}</text>`)}
        </svg>
        <div class="muted chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:var(--chart-blue)"></span>${avLabel}</span>
            ${sn && html`<span class="legend-item"><span class="legend-swatch" style="background:var(--chart-orange)"></span>${snLabel}</span>`}
            ${base && html`<span style="color:var(--chart-tick)">- - ${baseLabel}</span>`}
        </div>
    </div>`;
}
