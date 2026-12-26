import { html, useState, useEffect } from '../vendor/preact-htm-signals.js';
import { useChartWidth } from '../chartWidth.js';
import { t } from '../i18n.js';
import { fetchIndexHistory } from '../api.js';
import { buildComparison } from '../finance.js';
import { formatDate } from '../utils.js';

const PERIOD_KEYS = { '1mo': 'benchmark.period1mo', '3mo': 'benchmark.period3mo', '6mo': 'benchmark.period6mo', '1y': 'benchmark.period1y', '5y': 'benchmark.period5y' };
const PERIODS = ['1mo', '3mo', '6mo', '1y', '5y'];
const PERIOD_MONTHS = { '1mo': 1, '3mo': 3, '6mo': 6, '1y': 12, '5y': 60 };

/** Shortest period that covers the whole ledger (5y at most). */
function coveringPeriod(firstDate) {
    const m = /^(\d{4})-(\d{2})/.exec(String(firstDate ?? ''));
    if (!m) return '1y';
    const now = new Date();
    const months = (now.getFullYear() - Number(m[1])) * 12 + (now.getMonth() + 1 - Number(m[2]));
    return PERIODS.find(p => PERIOD_MONTHS[p] > months) || '5y';
}

export function BenchmarkPanel({ labels, values, settings }) {
    const chartW = useChartWidth();
    const locale = settings?.locale || 'en-US';
    useEffect(() => { if (labels && labels.length >= 2) load(); }, []);
    const INDEXES = [
        { value: '^JKSE', label: t(locale, 'benchmark.idxComposite') },
        { value: '^JKLQ45', label: t(locale, 'benchmark.lq45') },
    ];
    const [symbol, setSymbol] = useState('^JKSE');
    const [period, setPeriod] = useState(() => coveringPeriod(labels?.[0]));
    const [comp, setComp] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    async function load() {
        if (!labels || labels.length < 2) { setError(t(locale, 'benchmark.tooFewPoints')); return; }
        setLoading(true); setError('');
        try {
            const data = await fetchIndexHistory(symbol, period);
            const c = buildComparison(labels, values, data.points || []);
            if (!c) setError(t(locale, 'benchmark.noOverlap'));
            setComp(c);
        } catch (e) { setError(t(locale, 'benchmark.fetchFailed')); setComp(null); }
        finally { setLoading(false); }
    }

    const w = chartW, h = 220, padL = 48, padR = 12, padT = 12, padB = 28;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    let chart = '';
    if (comp) {
        const all = [...comp.portfolio, ...comp.index];
        const min = Math.min(...all), max = Math.max(...all);
        const x = i => padL + (i / Math.max(comp.labels.length - 1, 1)) * plotW;
        const y = v => padT + (1 - (v - min) / Math.max(max - min, 1e-9)) * plotH;
        const line = arr => arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
        // Both series are rebased to 100 at the first common date; the axis
        // makes "how far apart" readable instead of two bare slopes.
        const yTicks = Array.from({ length: 5 }, (_, i) => min + ((max - min) * i) / 4);
        const svgLabel = `${t(locale, 'benchmark.title')}: ${t(locale, 'benchmark.portfolioSeries')} vs ${t(locale, 'benchmark.indexSeries')}`;
        chart = html`<svg viewBox="0 0 ${w} ${h}" width="100%" class="chart-svg" role="img" aria-label=${svgLabel} style="background:var(--surface);border:1px solid var(--hairline);border-radius:10px; margin-top:8px">
            ${yTicks.map(v => html`<g>
                <line x1=${padL} y1=${y(v)} x2=${w - padR} y2=${y(v)} style="stroke:var(--chart-grid)" stroke-width="1" stroke-dasharray="3 4" />
                <text x=${padL - 6} y=${y(v) + 3} font-size="9" text-anchor="end" style="fill:var(--chart-tick)" font-family="monospace">${v.toFixed(max - min < 4 ? 1 : 0)}</text>
            </g>`)}
            <path d=${line(comp.portfolio)} fill="none" style="stroke:var(--chart-blue)" stroke-width="2" />
            <path d=${line(comp.index)} fill="none" style="stroke:var(--chart-purple)" stroke-width="2" stroke-dasharray="5 3" />
            ${comp.labels.map((l, i) => i % Math.ceil(comp.labels.length / 6) === 0
                ? html`<text x=${x(i)} y=${h - 8} font-size="9" text-anchor="middle" style="fill:var(--chart-tick)">${formatDate(l, locale, { month: 'short', year: '2-digit' })}</text>` : '')}
        </svg>
        <div class="muted chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:var(--chart-blue)"></span>${t(locale, 'benchmark.portfolioSeries')}</span> <span class="legend-item"><span class="legend-swatch legend-swatch--dashed" style="color:var(--chart-purple)"></span>${t(locale, 'benchmark.indexSeries')}</span>
            <span>${t(locale, 'benchmark.rebased')}</span>
        </div>`;
    }

    return html`<div class="card">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
            <h2 style="margin:0">${t(locale, 'benchmark.title')}</h2>
            <span style="flex:1"></span>
            <label class="muted" style="font-size:var(--fs-sm)">${t(locale, 'benchmark.indexSelect')}
                <select value=${symbol} onChange=${e => setSymbol(e.target.value)} style="width:auto">
                    ${INDEXES.map(o => html`<option value=${o.value}>${o.label}</option>`)}
                </select>
            </label>
            <select value=${period} onChange=${e => setPeriod(e.target.value)} style="width:auto" aria-label=${t(locale, 'benchmark.periodSelect')}>
                ${PERIODS.map(p => html`<option value=${p}>${t(locale, PERIOD_KEYS[p])}</option>`)}
            </select>
            <button class="btn-ghost btn-sm" onClick=${load} disabled=${loading}>${loading ? t(locale, 'benchmark.loading') : t(locale, 'ui.compare')}</button>
        </div>
        ${error && html`<p style="color:var(--danger); font-size:var(--fs-sm)">${error}</p>`}
        ${chart}
    </div>`;
}
