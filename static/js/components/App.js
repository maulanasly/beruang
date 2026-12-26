import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { getCurrentRoute, localize, followLink } from '../router.js';
import { CALC_LINKS } from '../nav.js';
import { loadSettings, saveSettings, LOCALE_OPTIONS, CURRENCY_OPTIONS, MARKET_OPTIONS, RESTORED_EVENT } from '../store.js';
import { t } from '../i18n.js';
import { Landing } from './Landing.js';
import { Overview } from './Overview.js';
import { MutualFunds } from './MutualFunds.js';
import { Stocks } from './Stocks.js';
import { TermDeposits } from './TermDeposits.js';
import { Ev } from './Ev.js';
import { RentVsBuy } from './RentVsBuy.js';
import { FlatLoan } from './FlatLoan.js';
import { DebtPayoff } from './DebtPayoff.js';
import { Retire } from './Retire.js';
import { Bonds } from './Bonds.js';
import { Footer } from './Footer.js';
import { NotFound } from './NotFound.js';

// No-JS fallback hook: without JS the nav panel stays visible (see CSS).
document.documentElement.classList.add('js');

// Feather-style inline icons (16px): gear for the settings popover,
// sun/moon for the theme toggle. Shown next to the *action* label, so
// "Dark" with a moon reads as the destination, not the current state.
const gearIcon = html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
const sunIcon = html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`;
const moonIcon = html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

export function App() {
    const [route, setRoute] = useState(getCurrentRoute());
    const [settings, setSettings] = useState(loadSettings());
    const [menuOpen, setMenuOpen] = useState(false);
    const [calcOpen, setCalcOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const settingsButtonRef = useRef(null);
    const calcButtonRef = useRef(null);
    const menuButtonRef = useRef(null);
    // Set when the calculators panel was opened by hovering, so the click
    // that usually follows pins it open instead of toggling it shut.
    const hoverOpened = useRef(false);
    // Latest open state for the window-level Escape handler (registered once).
    const openState = useRef({});
    openState.current = { menuOpen, calcOpen, settingsOpen };
    const lastPath = useRef(window.location.pathname);
    const locale = settings.locale;

    useEffect(() => {
        const h = () => {
            const path = window.location.pathname;
            const samePage = path === lastPath.current;
            lastPath.current = path;
            setRoute(getCurrentRoute());
            setMenuOpen(false);
            setCalcOpen(false);
            setSettingsOpen(false);
            // In-page hash links (#faq) also fire popstate: let the browser
            // keep its scroll to the anchor instead of jumping to the top.
            if (samePage) return;
            const hash = window.location.hash.slice(1);
            if (!hash) window.scrollTo(0, 0);
            requestAnimationFrame(() => {
                const target = hash && document.getElementById(decodeURIComponent(hash));
                if (target) target.scrollIntoView();
                // Move screen-reader/keyboard focus to the new page (main is
                // tabindex=-1 so this never shows a focus ring on click nav).
                document.getElementById('main')?.focus({ preventScroll: true });
            });
        };
        window.addEventListener('popstate', h);
        return () => window.removeEventListener('popstate', h);
    }, []);
    useEffect(() => {
        const onKey = (e) => {
            if (e.key !== 'Escape') return;
            const { menuOpen: m, calcOpen: c, settingsOpen: s } = openState.current;
            if (!m && !c && !s) return;
            setMenuOpen(false); setCalcOpen(false); setSettingsOpen(false);
            hoverOpened.current = false;
            // Return focus to the control that opened what just closed.
            requestAnimationFrame(() => {
                if (s) settingsButtonRef.current?.focus();
                else if (c) calcButtonRef.current?.focus();
                else if (m) menuButtonRef.current?.focus();
            });
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);
    useEffect(() => {
        if (!calcOpen && !settingsOpen && !menuOpen) return;
        const onDown = (e) => {
            if (!e.target.closest('.nav-drop')) { setCalcOpen(false); hoverOpened.current = false; }
            if (!e.target.closest('.settings-drop')) setSettingsOpen(false);
            // Mobile menu: a tap anywhere outside the panel and its toggle closes it.
            if (!e.target.closest('#primary-nav') && !e.target.closest('.menu-toggle')) setMenuOpen(false);
        };
        document.addEventListener('pointerdown', onDown);
        return () => document.removeEventListener('pointerdown', onDown);
    }, [calcOpen, settingsOpen, menuOpen]);
    // Keep the URL in the UI language (each language version is its own
    // canonical page); replaceState so the switch adds no history entry.
    useEffect(() => {
        const { pathname, search, hash } = window.location;
        const want = localize(pathname, locale);
        if (want !== pathname) {
            history.replaceState(history.state, '', want + search + hash);
            lastPath.current = want;
        }
    }, [route, locale]);
    // Same descriptive titles the server sends (Rust test keeps them equal).
    useEffect(() => { document.title = t(locale, `pageTitle.${route}`); }, [route, locale]);
    useEffect(() => { saveSettings(settings); document.documentElement.lang = locale.split('-')[0]; }, [settings]);
    // A backup restore writes settings straight to storage; pick them up so
    // the next settings change doesn't save the stale in-memory copy over them.
    useEffect(() => {
        const h = () => setSettings(loadSettings());
        window.addEventListener(RESTORED_EVENT, h);
        return () => window.removeEventListener(RESTORED_EVENT, h);
    }, []);
    useEffect(() => { document.documentElement.dataset.theme = settings.theme === 'dark' ? 'dark' : 'light'; }, [settings.theme]);
    const dark = settings.theme === 'dark';

    const pages = {
        home: html`<${Landing} settings=${settings} />`,
        portofolio: html`<${Overview} settings=${settings} />`,
        'mutual-funds': html`<${MutualFunds} settings=${settings} />`,
        stocks: html`<${Stocks} settings=${settings} />`,
        'term-deposits': html`<${TermDeposits} settings=${settings} />`,
        ev: html`<${Ev} settings=${settings} />`,
        'rent-buy': html`<${RentVsBuy} settings=${settings} />`,
        'flat-loan': html`<${FlatLoan} settings=${settings} />`,
        'debt-payoff': html`<${DebtPayoff} settings=${settings} />`,
        retire: html`<${Retire} settings=${settings} />`,
        bonds: html`<${Bonds} settings=${settings} />`,
        'not-found': html`<${NotFound} locale=${locale} />`,
    };

    // Same order everywhere (header, mobile menu, footer): home, the
    // calculators group (homepage grouping), portfolio. Links point at the
    // page in the current UI language.
    const calcLinks = CALC_LINKS.map(l => ({ ...l, to: localize(l.to, locale) }));
    const calcActive = calcLinks.some(l => l.key === route);
    const go = (e, to) => {
        if (followLink(e, to)) { setMenuOpen(false); setCalcOpen(false); hoverOpened.current = false; }
    };
    const hoverCapable = () => window.matchMedia?.('(hover: hover)').matches;

    return html`
        <div>
            <header class="ledger-header">
                <div class="topbar-main">
                    <div class="ledger-header__brand">
                        <a href="/" onClick=${e => go(e, '/')} aria-label="Beruang · ${t(locale, 'nav.home')}" style="display:flex; align-items:center; gap:10px; text-decoration:none; color:inherit">
                            <svg width="28" height="28" viewBox="0 0 64 64" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="14" style="fill:var(--ledger)"/><circle cx="32" cy="32" r="20" fill="none" style="stroke:var(--paper)" stroke-width="3.5"/><text x="32" y="41.5" font-family="Georgia, serif" font-size="23" font-weight="bold" style="fill:var(--paper)" text-anchor="middle">Rp</text></svg>
                            ${t(locale, 'hero.brand')} <small>${t(locale, 'hero.title')}</small>
                        </a>
                    </div>
                    <div class="header-tools" role="group" aria-label=${t(locale, 'settings.groupLabel')}>
                        <div class="settings-drop">
                            <button ref=${settingsButtonRef} type="button" class="settings-toggle" title=${t(locale, 'settings.groupLabel')} aria-label=${t(locale, 'settings.groupLabel')} aria-haspopup="dialog" aria-expanded=${settingsOpen} aria-controls="settings-panel" onClick=${() => setSettingsOpen(!settingsOpen)}>
                                ${gearIcon}
                            </button>
                            ${settingsOpen && html`<div id="settings-panel" class="settings-drop__panel" role="dialog" aria-label=${t(locale, 'settings.groupLabel')}>
                                <label>${t(locale, 'settings.locale')}
                                    <select value=${locale} onChange=${e=>setSettings({...settings, locale:e.target.value})}>
                                        ${LOCALE_OPTIONS.map(o=> html`<option value=${o.value}>${o.label}</option>`)}
                                    </select>
                                </label>
                                <label>${t(locale, 'settings.currency')}
                                    <select value=${settings.currency} onChange=${e=>setSettings({...settings, currency:e.target.value})}>
                                        ${CURRENCY_OPTIONS.map(o=> html`<option value=${o.value}>${t(locale, o.labelKey)}</option>`)}
                                    </select>
                                </label>
                                <label>${t(locale, 'settings.market')}
                                    <select value=${settings.market} onChange=${e=>setSettings({...settings, market:e.target.value})}>
                                        ${MARKET_OPTIONS.map(o=> html`<option value=${o.value}>${t(locale, o.labelKey)}</option>`)}
                                    </select>
                                </label>
                                <label>${t(locale, 'settings.taxRate')} (%)
                                    <input type="number" min="0" max="100" step="1" value=${Math.round((settings.taxRate ?? 0.2) * 100)} onInput=${e => setSettings({ ...settings, taxRate: Math.max(0, Math.min(1, (Number(e.target.value) || 0) / 100)) })} />
                                </label>
                            </div>`}
                        </div>
                        <button type="button" class="theme-toggle" title=${t(locale, 'ui.theme')} aria-label=${dark ? t(locale, 'ui.themeToLight') : t(locale, 'ui.themeToDark')} aria-pressed=${dark} onClick=${() => setSettings({...settings, theme: dark ? 'light' : 'dark', themeExplicit: true})}>
                            ${dark ? sunIcon : moonIcon} ${dark ? t(locale, 'ui.themeLight') : t(locale, 'ui.themeDark')}
                        </button>
                    </div>
                    <button ref=${menuButtonRef} class="menu-toggle" aria-expanded=${menuOpen} aria-controls="primary-nav" aria-label=${t(locale, 'ui.menu')} onClick=${() => setMenuOpen(!menuOpen)}>
                        <span class=${menuOpen ? 'menu-icon open' : 'menu-icon'} aria-hidden="true"></span>
                    </button>
                    <nav id="primary-nav" class=${menuOpen ? 'topnav open' : 'topnav'} aria-label=${t(locale, 'ui.navLabel')}>
                        <a href="/" class=${route==='home'?'active':''} aria-current=${route==='home' ? 'page' : null} onClick=${e=>go(e, '/')}>${t(locale, 'nav.home')}</a>
                        <div class="nav-drop"
                            onPointerEnter=${e => { if (e.pointerType === 'mouse' && hoverCapable() && !calcOpen) { hoverOpened.current = true; setCalcOpen(true); } }}
                            onPointerLeave=${e => { if (e.pointerType === 'mouse' && hoverOpened.current) { hoverOpened.current = false; setCalcOpen(false); } }}>
                            <button ref=${calcButtonRef} type="button" class=${calcActive ? 'nav-drop__btn active' : 'nav-drop__btn'} aria-expanded=${calcOpen} aria-controls="calc-menu" onClick=${() => {
                                // A click after hover-open pins the panel (it stays when the
                                // pointer leaves); otherwise the button toggles.
                                if (hoverOpened.current) { hoverOpened.current = false; return; }
                                setCalcOpen(!calcOpen);
                            }} onKeyDown=${e => {
                                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    setCalcOpen(true);
                                    requestAnimationFrame(() => document.getElementById('calc-menu')?.querySelector('a')?.focus());
                                }
                            }}>
                                ${t(locale, 'nav.calculators')} <span class="nav-drop__chev" aria-hidden="true">${calcOpen ? '▴' : '▾'}</span>
                            </button>
                            ${calcOpen && html`<div id="calc-menu" class="nav-drop__panel" role="group" aria-label=${t(locale, 'nav.calculators')} onKeyDown=${e => {
                                const links = Array.from(e.currentTarget.querySelectorAll('a'));
                                const i = links.indexOf(document.activeElement);
                                if (e.key === 'ArrowDown') { e.preventDefault(); links[(i + 1) % links.length]?.focus(); }
                                else if (e.key === 'ArrowUp') { e.preventDefault(); links[(i - 1 + links.length) % links.length]?.focus(); }
                                else if (e.key === 'Home') { e.preventDefault(); links[0]?.focus(); }
                                else if (e.key === 'End') { e.preventDefault(); links[links.length - 1]?.focus(); }
                            }}>
                                ${calcLinks.map(l => html`<a href=${l.to} class=${route===l.key?'active':''} aria-current=${route===l.key ? 'page' : null} onClick=${e=>go(e, l.to)}>
                                    <span class="nav-drop__title">${t(locale, l.labelKey)}</span>
                                    <span class="nav-drop__desc">${t(locale, l.descKey)}</span>
                                </a>`)}
                            </div>`}
                        </div>
                        <div class="topnav__section" role="group" aria-label=${t(locale, 'nav.calculators')}>
                            <span class="topnav__label" aria-hidden="true">${t(locale, 'nav.calculators')}</span>
                            ${calcLinks.map(l => html`<a href=${l.to} class=${route===l.key?'active sub':'sub'} aria-current=${route===l.key ? 'page' : null} onClick=${e=>go(e, l.to)}>${t(locale, l.labelKey)}</a>`)}
                        </div>
                        <a href="/portofolio" class=${route==='portofolio'?'active topnav__portfolio':'topnav__portfolio'} aria-current=${route==='portofolio' ? 'page' : null} onClick=${e=>go(e, '/portofolio')}>${t(locale, 'nav.portfolio')}</a>
                    </nav>
                </div>
            </header>
            <main id="main" tabindex="-1">
                ${pages[route] || pages['not-found']}
            </main>
            <${Footer} settings=${settings} />
        </div>
    `;
}
