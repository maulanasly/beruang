import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';

// Zero-dependency SVG bars for actual deposit schedules. Homepage concepts
// use text links instead of illustrative charts that could read as results.

const PAD = 4;

/** Mini bar chart. `colors` optional per-bar; `titles` per-bar tooltips. */
export function MiniBars({ values, colors, titles, color = 'var(--chart-blue)', w = 132, h = 48 }) {
    const max = Math.max(...values, 1);
    const n = values.length;
    const gap = 6;
    const bw = (w - PAD * 2 - gap * (n - 1)) / n;
    return html`<svg class="mini" viewBox="0 0 ${w} ${h}" width=${w} height=${h} aria-hidden="true">
        ${values.map((v, i) => {
            const bh = (v / max) * (h - PAD * 2);
            return html`<rect x=${(PAD + i * (bw + gap)).toFixed(1)} y=${(h - PAD - bh).toFixed(1)}
                width=${bw.toFixed(1)} height=${bh.toFixed(1)} rx="2"
                fill=${(colors && colors[i]) || color} opacity="0.85"
                >${titles && titles[i] ? html`<title>${titles[i]}</title>` : ''}</rect>`;
        })}
    </svg>`;
}

// Concept explainers: the "aha" ideas, each linking into its calculator.
const CONCEPTS = [
    {
        path: '/kalkulator/reksa-dana',
        titleKey: 'home.conceptXirrTitle', descKey: 'home.conceptXirrDesc',
    },
    {
        path: '/kalkulator/bunga-flat',
        titleKey: 'home.conceptFlatTitle', descKey: 'home.conceptFlatDesc',
    },
    {
        path: '/kalkulator/dana-pensiun',
        titleKey: 'home.conceptCompoundTitle', descKey: 'home.conceptCompoundDesc',
    },
];

export function ConceptBand({ settings, go }) {
    const locale = settings.locale;
    return html`<section aria-label=${t(locale, 'home.conceptTitle')}>
        <h2 class="concept-band__heading">${t(locale, 'home.conceptTitle')}</h2>
        <div class="concept-band">
            ${CONCEPTS.map(c => html`<a class="concept-row" href=${c.path} onClick=${e => go(e, c.path)}>
                <h3 class="concept-row__title">${t(locale, c.titleKey)}</h3>
                <span class="muted concept-row__desc">${t(locale, c.descKey)}</span>
            </a>`)}
        </div>
    </section>`;
}
