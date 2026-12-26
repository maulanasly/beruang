// History-API router: clean shareable paths (fragments never reach
// servers or link-preview scrapers, so calculator state lives in the
// pathname + real query string). Indonesian-first canonicals; the app
// also answers its legacy English paths.
const routes = {
    '/': 'home',
    '/portofolio': 'portofolio',
    '/overview': 'portofolio',
    '/mutual-funds': 'mutual-funds',
    '/kalkulator/reksa-dana': 'mutual-funds',
    '/calculators/mutual-funds': 'mutual-funds',
    '/stocks': 'stocks',
    '/kalkulator/saham': 'stocks',
    '/calculators/stocks': 'stocks',
    '/term-deposits': 'term-deposits',
    '/kalkulator/deposito': 'term-deposits',
    '/calculators/term-deposits': 'term-deposits',
    '/ev': 'ev',
    '/kalkulator/mobil-listrik': 'ev',
    '/calculators/ev': 'ev',
    '/rent-vs-buy': 'rent-buy',
    '/kalkulator/sewa-vs-beli': 'rent-buy',
    '/calculators/rent-vs-buy': 'rent-buy',
    '/flat-loan': 'flat-loan',
    '/kalkulator/bunga-flat': 'flat-loan',
    '/calculators/flat-rate-loan': 'flat-loan',
    '/bonds': 'bonds',
    '/kalkulator/obligasi': 'bonds',
    '/calculators/government-bonds': 'bonds',
    '/debt-payoff': 'debt-payoff',
    '/kalkulator/lunas-utang': 'debt-payoff',
    '/calculators/debt-payoff': 'debt-payoff',
    '/retirement': 'retire',
    '/kalkulator/dana-pensiun': 'retire',
    '/calculators/retirement': 'retire',
};

// Canonical (shareable, Indonesian-first) path per route.
export const canonicalPath = {
    home: '/',
    portofolio: '/portofolio',
    'mutual-funds': '/kalkulator/reksa-dana',
    stocks: '/kalkulator/saham',
    'term-deposits': '/kalkulator/deposito',
    ev: '/kalkulator/mobil-listrik',
    'rent-buy': '/kalkulator/sewa-vs-beli',
    'flat-loan': '/kalkulator/bunga-flat',
    'bonds': '/kalkulator/obligasi',
    'debt-payoff': '/kalkulator/lunas-utang',
    retire: '/kalkulator/dana-pensiun',
};

// English alias per calculator. Each language version is its own canonical
// page (hreflang pairs them); the URL follows the UI language.
export const englishPath = {
    'mutual-funds': '/calculators/mutual-funds',
    stocks: '/calculators/stocks',
    'term-deposits': '/calculators/term-deposits',
    ev: '/calculators/ev',
    'rent-buy': '/calculators/rent-vs-buy',
    'flat-loan': '/calculators/flat-rate-loan',
    bonds: '/calculators/government-bonds',
    'debt-payoff': '/calculators/debt-payoff',
    retire: '/calculators/retirement',
};

/** Language of the URL itself: 'en-US' / 'id-ID' for calculator pages, else null. */
export function urlLocale(pathname = window.location.pathname) {
    if (pathname.startsWith('/calculators/')) return 'en-US';
    if (pathname.startsWith('/kalkulator/')) return 'id-ID';
    return null;
}

/**
 * The same page in the given UI language: "/kalkulator/saham?s=x" becomes
 * "/calculators/stocks?s=x" in en-US. Pages without an English alias (home,
 * portfolio) and unknown paths come back unchanged.
 */
export function localize(path, locale) {
    const m = /^([^?#]*)(.*)$/.exec(path);
    const route = routes[m[1].replace(/\/+$/, '') || '/'];
    if (!route || !englishPath[route]) return path;
    return (locale === 'en-US' ? englishPath[route] : canonicalPath[route]) + m[2];
}

/**
 * Click handler for in-app links. Modified clicks (new tab, new window,
 * download) and non-primary buttons stay with the browser.
 */
export function followLink(e, to) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
    e.preventDefault();
    navigate(to);
    return true;
}

// One-time upgrade: old `#/path` links become real paths without reload.
function upgradeLegacyHash() {
    const h = window.location.hash;
    if (h && h.startsWith('#/')) {
        history.replaceState(null, '', h.slice(1) + window.location.search);
    }
}

function cleanPath() {
    upgradeLegacyHash();
    const p = window.location.pathname.replace(/\/+$/, '') || '/';
    return p;
}

export function getCurrentRoute() {
    // Unknown paths get a not-found page (the server answers them with 404).
    return routes[cleanPath()] || 'not-found';
}
export function getRouteQuery() {
    return new URLSearchParams(window.location.search);
}
export function navigate(path) {
    if (window.location.pathname + window.location.search === path) return;
    history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
}
