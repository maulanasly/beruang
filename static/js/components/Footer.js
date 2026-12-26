import { html } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';
import { localize, followLink } from '../router.js';
import { CALC_LINKS } from '../nav.js';

// Compact modern footer: one flex band (brand · inline nav) plus a
// single-line data note. Same destinations and order as the header
// (home, calculators, portfolio), from the shared CALC_LINKS list.
export function Footer({ settings }) {
    const locale = settings.locale;
    const go = (e, path) => followLink(e, path);
    // Flat, labelled link groups: every destination visible and styled the
    // same (the old "More" popover hid six of nine calculators).
    return html`<footer class="site-footer">
        <div class="site-footer__bar">
            <div class="site-footer__brand">
                <strong>Beruang</strong>
                <span class="muted">${t(locale, 'footer.tagline')}</span>
            </div>
            <nav class="site-footer__nav" aria-label=${t(locale, 'footer.navLabel')}>
                <div class="site-footer__group">
                    <h2 class="site-footer__label">${t(locale, 'footer.siteLabel')}</h2>
                    <a href="/" onClick=${e => go(e, '/')}>${t(locale, 'nav.home')}</a>
                    <a href="/portofolio" onClick=${e => go(e, '/portofolio')}>${t(locale, 'nav.portfolio')}</a>
                </div>
                <div class="site-footer__group site-footer__group--calcs">
                    <h2 class="site-footer__label">${t(locale, 'nav.calculators')}</h2>
                    ${CALC_LINKS.map(l => {
                        const to = localize(l.to, locale);
                        return html`<a href=${to} onClick=${e => go(e, to)}>${t(locale, l.labelKey)}</a>`;
                    })}
                </div>
            </nav>
        </div>
        <p class="site-footer__note">${t(locale, 'footer.dataNote')}</p>
    </footer>`;
}
