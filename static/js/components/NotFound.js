import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';
import { localize, followLink } from '../router.js';
import { CALC_LINKS } from '../nav.js';

// Unknown address: say so plainly and offer the real destinations (the
// server answers these paths with 404 + noindex, so this is not a soft 404).
export function NotFound({ locale }) {
    const go = (e, to) => followLink(e, to);
    return html`<section class="card not-found">
        <h1>${t(locale, 'notFound.title')}</h1>
        <p class="muted">${t(locale, 'notFound.body')}</p>
        <p><a class="btn-link" href="/" onClick=${e => go(e, '/')}>${t(locale, 'notFound.home')}</a></p>
        <h2 class="smallcaps">${t(locale, 'notFound.calcsLabel')}</h2>
        <ul class="not-found__list">
            ${CALC_LINKS.map(l => {
                const to = localize(l.to, locale);
                return html`<li><a href=${to} onClick=${e => go(e, to)}>${t(locale, l.labelKey)}</a></li>`;
            })}
        </ul>
    </section>`;
}
