import { html, useState } from '../vendor/preact-htm-signals.js';
import { useChartWidth } from '../chartWidth.js';
import { t } from '../i18n.js';
import { fetchPriceHistory } from '../api.js';
import { formatPercent, errorMessage } from '../utils.js';

const PERIODS = ['1mo', '3mo', '6mo', '1y', '5y'];

export function PriceHistory({ symbol, settings }) {
    const chartW = useChartWidth();
    const locale = settings?.locale || 'en-US';
    const [period, setPeriod] = useState('1y');
    const [points, setPoints] = useState([]);
    const [name, setName] = useState('');
    const [yield_, setYield] = useState(null);
    const [stale, setStale] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [loaded, setLoaded] = useState(false);

    async function load() {
        const sym = String(symbol || '').trim().toUpperCase();
        if (sym.length < 3) return;
        setLoading(true); setError('');
        try {
            const data = await fetchPriceHistory(sym, period);
            setPoints(data.points || []); setName(data.name || sym);
            setYield(data.dividend_yield ?? null); setLoaded(true);
            setStale(data.delayed ? t(locale, 'market.delayedAsOf', { date: data.as_of }) : '');
        } catch (e) { setError(errorMessage(e, settings.locale)); setPoints([]); setLoaded(false); }
        finally { setLoading(false); }
    }

    const closes = points.map(p => p.close).filter(v => typeof v === 'number');
    const min = closes.length ? Math.min(...closes) : 0;
    const max = closes.length ? Math.max(...closes) : 1;
    const w = chartW, h = 140, pad = 8;
    const x = i => pad + (i / Math.max(closes.length - 1, 1)) * (w - pad * 2);
    const y = v => pad + (1 - (v - min) / Math.max(max - min, 1e-9)) * (h - pad * 2);
    const d = closes.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');

    const svgLabel = `${t(locale, 'priceHistory.title')}: ${name || symbol}`;
    return html`<div class="card">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
            <h2 style="margin:0">${t(locale, 'priceHistory.title')}</h2>
            ${yield_ != null && html`<span class="muted" style="font-size:var(--fs-sm); border:1px solid var(--hairline); border-radius:999px; padding:2px 8px">yield ${formatPercent(yield_, locale)}</span>`}
            <span style="flex:1"></span>
            <select value=${period} onChange=${e => setPeriod(e.target.value)} style="width:auto" aria-label=${t(locale, 'priceHistory.title')}>
                ${PERIODS.map(p => html`<option value=${p}>${p}</option>`)}
            </select>
            <button class="btn-ghost btn-sm" onClick=${load} disabled=${loading}>${loading ? t(locale, 'ui.loading') : t(locale, 'ui.load')}</button>
        </div>
        ${error && html`<p style="color:var(--danger); font-size:var(--fs-sm)">${error}</p>`}
        ${loaded && !closes.length && html`<p class="muted" style="font-size:var(--fs-sm)">${t(locale, 'priceHistory.noData')}</p>`}
        ${closes.length > 1 && html`<div>
            <p class="muted" style="font-size:var(--fs-sm)">${name} · ${closes.length} closes${stale ? ` · ${stale}` : ''}</p>
            <svg viewBox="0 0 ${w} ${h}" width="100%" class="chart-svg" role="img" aria-label=${svgLabel} style="background:var(--surface);border:1px solid var(--hairline);border-radius:10px">
                <title>${svgLabel}</title>
                <path d=${d} fill="none" style="stroke:var(--chart-blue)" stroke-width="1.5" />
            </svg>
        </div>`}
    </div>`;
}
