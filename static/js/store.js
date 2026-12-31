import { urlLocale } from './router.js';
import { isOldRow, upgradeDeposits } from './deposits.js';

const SETTINGS_KEY = 'beruang.settings';
const LEDGERS_KEY = 'beruang.ledgers';
const GOALS_KEY = 'beruang.goals';
const OLD_DEPOSITS_KEY = 'beruang.deposits.v1';

export const GOALS_ASSETS = ['mutual-funds', 'stocks', 'term-deposits'];

// Example ledgers are realistic IDR monthly contributions (Rp1jt/month)
// so first-run and "Try with example" results read as plausible returns.
// Stocks: the opening buy is the contribution; later monthly buys go in
// new_share_purchases, the only cash flow the oracle MoM nets out.
const DEFAULT_MF = [
    { date: '2025-11-30', installment_amount: 1000000, current_value: 1000000 },
    { date: '2025-12-31', installment_amount: 1000000, current_value: 2009000 },
    { date: '2026-01-31', installment_amount: 1000000, current_value: 2997000 },
    { date: '2026-02-28', installment_amount: 1000000, current_value: 4030000 },
    { date: '2026-03-31', installment_amount: 1000000, current_value: 5042000 },
    { date: '2026-04-30', installment_amount: 1000000, current_value: 6022000 },
    { date: '2026-05-31', installment_amount: 1000000, current_value: 7070000 },
    { date: '2026-06-30', installment_amount: 1000000, current_value: 8112000 },
    { date: '2026-07-31', installment_amount: 1000000, current_value: 9128000 },
    { date: '2026-08-31', installment_amount: 1000000, current_value: 10219000 },
    { date: '2026-09-30', installment_amount: 1000000, current_value: 11188000 },
    { date: '2026-10-31', installment_amount: 1000000, current_value: 12266000 },
];
const DEFAULT_STOCKS = [
    { symbol: 'BBCA.JK', date: '2026-05-31', installment_amount: 1000000, new_share_purchases: 0, dividends: 0, dividend_yield: null, current_value: 1000000 },
    { symbol: 'BBCA.JK', date: '2026-06-30', installment_amount: 0, new_share_purchases: 1000000, dividends: 0, dividend_yield: null, current_value: 2021000 },
    { symbol: 'BBCA.JK', date: '2026-07-31', installment_amount: 0, new_share_purchases: 1000000, dividends: 0, dividend_yield: null, current_value: 2985000 },
    { symbol: 'BBCA.JK', date: '2026-08-31', installment_amount: 0, new_share_purchases: 1000000, dividends: 0, dividend_yield: null, current_value: 4060000 },
    { symbol: 'BBCA.JK', date: '2026-09-30', installment_amount: 0, new_share_purchases: 1000000, dividends: 42000, dividend_yield: null, current_value: 5032000 },
    { symbol: 'BBCA.JK', date: '2026-10-31', installment_amount: 0, new_share_purchases: 1000000, dividends: 0, dividend_yield: null, current_value: 5957000 },
];
const DEFAULT_TD = [
    { date: '2026-09-30', amount: 10000000, interest_rate: 4, term_months: 12, maturity_date: '', rollover: 0 },
    { date: '2026-10-31', amount: 10000000, interest_rate: 3.5, term_months: 6, maturity_date: '', rollover: 0 },
];
// The sample shown until v0.13, so saved copies stay recognized as a sample.
const OLD_DEFAULT_TD = '2026-09-30:10000000|2026-10-31:10000000';

function load(key) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function save(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}
// Fallible variant: localStorage can throw (quota, private mode) and the
// silent `save` would let backup/restore UI claim success it didn't earn.
function trySave(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return { ok: true }; }
    catch (e) { return { ok: false }; }
}
export function trySaveSettings(s) { return trySave(SETTINGS_KEY, s); }
export function trySaveLedgers(l) { return trySave(LEDGERS_KEY, l); }
export function trySaveGoals(g) { return trySave(GOALS_KEY, g); }

// Fired after a full backup restore so mounted views (App settings,
// Overview ledgers) re-read storage; same-tab writes never fire `storage`.
export const RESTORED_EVENT = 'beruang:restored';

const oneOf = (options, value) => options.some(o => o.value === value);

/** Keep only known settings with valid values. A bad locale/currency would
 *  make Intl.NumberFormat throw and crash every page. */
export function sanitizeSettings(s) {
    if (!s || typeof s !== 'object') return {};
    const out = {};
    if (oneOf(LOCALE_OPTIONS, s.locale)) out.locale = s.locale;
    if (oneOf(CURRENCY_OPTIONS, s.currency)) out.currency = s.currency;
    if (oneOf(MARKET_OPTIONS, s.market)) out.market = s.market;
    if (typeof s.taxRate === 'number' && s.taxRate >= 0 && s.taxRate <= 1) out.taxRate = s.taxRate;
    if (s.theme === 'dark' || s.theme === 'light') out.theme = s.theme;
    if (typeof s.themeExplicit === 'boolean') out.themeExplicit = s.themeExplicit;
    return out;
}

export function loadSettings() {
    const s = sanitizeSettings(load(SETTINGS_KEY));
    const nav = typeof navigator !== 'undefined' && navigator.language?.startsWith('id') ? 'id-ID' : 'en-US';
    // First visit: a calculator URL's language beats the browser language,
    // so an English search result opens in English (and vice versa). A
    // saved choice always wins after that.
    const fromUrl = typeof window !== 'undefined' ? urlLocale(window.location.pathname) : null;
    const themeExplicit = s.themeExplicit === true;
    return {
        locale: s.locale || fromUrl || nav,
        currency: s.currency || 'IDR',
        market: s.market || 'IDX',
        taxRate: s.taxRate ?? 0.20,
        // Light is the default; dark persists only after an explicit
        // toggle (themeExplicit). OS dark preference alone never darkens
        // the app, and pre-marker stored themes are treated as unset.
        theme: themeExplicit && s.theme ? s.theme : 'light',
        // Carried through so saving any other setting keeps the choice.
        themeExplicit,
    };
}
export function saveSettings(s) { save(SETTINGS_KEY, s); }

/** Saved deposits in the current shape; old rows are kept once as a copy. */
function readDeposits(s) {
    const saved = s?.['term-deposits'];
    if (!Array.isArray(saved?.entries)) return DEFAULT_TD.map(e => ({ ...e }));
    if (!saved.entries.some(isOldRow)) return saved.entries;
    const key = saved.entries.map(e => `${e.date}:${Number(e.installment_amount)}`).join('|');
    if (key === OLD_DEFAULT_TD && Number(saved.apy) === 0.06) return DEFAULT_TD.map(e => ({ ...e }));
    if (!load(OLD_DEPOSITS_KEY)) save(OLD_DEPOSITS_KEY, saved);
    return upgradeDeposits(saved.entries, saved.apy);
}

export function loadLedgers() {
    const s = load(LEDGERS_KEY);
    const results = s?.results ?? { 'mutual-funds': null, stocks: null, 'term-deposits': null };
    return {
        'mutual-funds': s?.['mutual-funds'] ?? DEFAULT_MF.map(e => ({ ...e })),
        stocks: s?.stocks ?? DEFAULT_STOCKS.map(e => ({ ...e })),
        'term-deposits': { entries: readDeposits(s) },
        // Results from the old compounding calculation can't be shown anymore.
        results: results['term-deposits']?.timeline ? results : { ...results, 'term-deposits': null },
    };
}
export function saveLedgers(ledgers) { save(LEDGERS_KEY, ledgers); }

// Persist edited rows without touching stored results, so navigating
// away never loses uncalculated edits. Results keep their own snapshot.
export function saveEntries(asset, entries) {
    const l = loadLedgers();
    if (asset === 'term-deposits') {
        l['term-deposits'] = { entries };
    } else {
        l[asset] = entries;
    }
    saveLedgers(l);
}

/**
 * True when every non-empty ledger is still the built-in sample (a first
 * visit, or "Muat data contoh"), so the dashboard can say it is not the
 * visitor's own money.
 */
export function isSampleLedgers(l) {
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const parts = [[l['mutual-funds'], DEFAULT_MF], [l.stocks, DEFAULT_STOCKS], [l['term-deposits']?.entries, DEFAULT_TD]]
        .filter(([rows]) => rows?.length);
    return parts.length > 0 && parts.every(([rows, sample]) => same(rows, sample));
}

/** Empty ledgers (stored explicitly, so the samples don't come back). */
export function emptyLedgers() {
    return { 'mutual-funds': [], stocks: [], 'term-deposits': { entries: [] }, results: { 'mutual-funds': null, stocks: null, 'term-deposits': null } };
}

export const SAMPLE_STOCKS = DEFAULT_STOCKS.map(e => ({ ...e }));
export const SAMPLE_MF = DEFAULT_MF.map(e => ({ ...e }));
export const SAMPLE_TD = { entries: DEFAULT_TD.map(e => ({ ...e })) };

function defaultGoals() {
    return {
        overall: { target: 0, targetDate: '' },
        assets: {
            'mutual-funds': { target: 0 },
            stocks: { target: 0 },
            'term-deposits': { target: 0 },
        },
    };
}
export function loadGoals() {
    const goals = defaultGoals();
    let raw = null;
    try { const s = localStorage.getItem(GOALS_KEY); raw = s ? JSON.parse(s) : null; } catch { return goals; }
    if (!raw || typeof raw !== 'object') return goals;
    const overallTarget = Number(raw.overall?.target);
    if (Number.isFinite(overallTarget) && overallTarget > 0) goals.overall.target = overallTarget;
    if (raw.overall?.targetDate) goals.overall.targetDate = String(raw.overall.targetDate);
    for (const asset of GOALS_ASSETS) {
        const v = Number(raw.assets?.[asset]?.target);
        if (Number.isFinite(v) && v > 0) goals.assets[asset].target = v;
    }
    return goals;
}
export function saveGoals(goals) { save(GOALS_KEY, goals); }

export const MARKET_OPTIONS = [
    { value: 'IDX', label: 'Indonesia (IDX)', labelKey: 'settings.marketIdx', short: 'IDX', suffix: '.JK' },
    { value: 'US', label: 'United States (NYSE/NASDAQ)', labelKey: 'settings.marketUs', short: 'US', suffix: '' },
];
export const LOCALE_OPTIONS = [
    { label: 'English (US)', short: 'EN', value: 'en-US' },
    { label: 'Bahasa Indonesia', short: 'ID', value: 'id-ID' },
];
export const CURRENCY_OPTIONS = [
    { label: 'US Dollar (USD)', labelKey: 'settings.currencyUsd', short: 'USD', value: 'USD' },
    { label: 'Indonesian Rupiah (IDR)', labelKey: 'settings.currencyIdr', short: 'IDR', value: 'IDR' },
];
