import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';
import { followLink } from '../router.js';

// Orientation trail on calculator pages: Home / Calculators / This tool.
// There is no separate calculators page, so "Calculators" links to the
// full list on the homepage. The last item uses the same label as the
// nav and the page H1.
export function Crumbs({ locale, currentKey }) {
    const go = (e, to) => followLink(e, to);
    return html`<nav class="crumbs" aria-label=${t(locale, 'ui.breadcrumb')}>
        <a href="/" onClick=${e => go(e, '/')}>${t(locale, 'nav.home')}</a>
        <span aria-hidden="true">/</span>
        <a href="/#calculator-index" onClick=${e => go(e, '/#calculator-index')}>${t(locale, 'nav.calculators')}</a>
        <span aria-hidden="true">/</span>
        <span aria-current="page">${t(locale, currentKey)}</span>
    </nav>`;
}
