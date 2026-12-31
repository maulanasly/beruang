import { t } from './i18n.js';

// Rupiah is never quoted in sen, so ".00" is pure noise on IDR amounts;
// "Rp" (narrow symbol) reads native in both locales instead of "IDR".
const ZERO_DECIMAL = new Set(['IDR', 'JPY', 'KRW', 'VND']);
export function currencyDigits(currency) { return ZERO_DECIMAL.has(currency) ? 0 : 2; }
export function formatCurrency(value, locale = 'id-ID', currency = 'IDR') {
    if (value == null || isNaN(value)) return '-';
    const d = currencyDigits(currency);
    return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: d, maximumFractionDigits: d }).format(value);
}
// Annualized rates (XIRR/TWR) explode when the window is a few weeks or a
// value jumps; "293,431,598,517%" is worse than no number for a tool whose
// pitch is exact math. Beyond ±1000%/yr we say so instead of printing it.
export const RATE_LIMIT = 10;
export function isMeaningfulRate(value) {
    return value != null && Number.isFinite(value) && Math.abs(value) <= RATE_LIMIT;
}
export function formatRate(value, locale = 'id-ID') {
    if (value == null || isNaN(value)) return '-';
    if (!isMeaningfulRate(value)) return t(locale, 'kpi.notMeaningful');
    return formatPercent(value, locale);
}
export function formatPercent(value, locale = 'id-ID') {
    if (value == null || isNaN(value)) return '-';
    return new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}
export function formatNumber(value, locale = 'id-ID') {
    if (value == null || isNaN(value)) return '-';
    return new Intl.NumberFormat(locale, { minimumFractionDigits: 0, maximumFractionDigits: 6 }).format(value);
}
// Compact currency for result cards: exact below Rp1jt (or 1M), shortened
// above ("Rp1,67 M") so long figures never overflow their pill. Pair with
// title={formatCurrency(...)} to keep the exact value one hover away.
export function formatCompactCurrency(value, locale = 'id-ID', currency = 'IDR') {
    if (value == null || isNaN(value)) return '-';
    if (Math.abs(value) < 1000000) return formatCurrency(value, locale, currency);
    return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', notation: 'compact', maximumFractionDigits: 2 }).format(value);
}
export function formatCellValue(key, value, locale, currency) {
    if (value == null) return '-';
    const k = String(key).toLowerCase();
    const percentKeys = new Set(['xirr','roi','mom_return','apy','monthly_rate','dividend_yield']);
    if (k === 'date' || k.endsWith('_date')) return formatDate(value, locale);
    if (k === 'xirr') return formatRate(value, locale);
    if (percentKeys.has(k)) return formatPercent(value, locale);
    if (k.includes('value') || k.includes('installment') || k.includes('contribution') || k.includes('purchase') || k.includes('dividend') || k.includes('interest') || k.includes('fv') || k.includes('invested')) {
        return formatCurrency(value, locale, currency);
    }
    if (typeof value === 'number') return formatNumber(value, locale);
    return String(value);
}
export function parseLocaleNumber(str) {
    if (str == null) return 0;
    const cleaned = String(str).replace(/[^0-9\-\.]/g, '');
    const n = parseFloat(cleaned);
    return isNaN(n) ? 0 : n;
}

/**
 * Port of useMarket.displaySymbol: the `.JK` suffix stays in the underlying
 * data and is only stripped for display when the IDX market is active.
 */
export function displaySymbol(symbol, market = 'IDX') {
    if (typeof symbol !== 'string') return symbol;
    const suffix = market === 'IDX' ? '.JK' : '';
    if (!suffix) return symbol;
    return symbol.endsWith(suffix) ? symbol.slice(0, -suffix.length) : symbol;
}

// Chart axis ticks: locale-aware compact numbers. A hand-rolled "625M"
// reads as 625 miliar (1e9) in id-ID; Intl gives "625 jt" there and
// "625M" in en-US.
const axisFmtCache = {};
export function formatAxis(value, locale = 'id-ID') {
    if (value == null || isNaN(value)) return '';
    axisFmtCache[locale] ??= new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
    return axisFmtCache[locale].format(value);
}
/** Short period labels for chart axes and timelines ("Th3" / "Y3"). */
export function yearLabel(n, locale) { return t(locale, 'chart.year', { n }); }
export function monthLabel(n, locale) { return t(locale, 'chart.month', { n }); }

/** Locale number with a fixed number of decimals (9,4 in id-ID). */
export function formatFixed(value, locale = 'id-ID', digits = 1) {
    if (value == null || isNaN(value)) return '-';
    return new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

/** ISO "YYYY-MM-DD" to a short local date without the UTC shift of new Date(iso). */
export function formatDate(iso, locale = 'id-ID', opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
    if (!m) return iso == null ? '-' : String(iso);
    return new Intl.DateTimeFormat(locale, opts).format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/**
 * One translated message per failure class. Raw server details are
 * English, use 0-based field paths, and arrive JSON-quoted; users get a
 * localized sentence instead (client-side validation names the field).
 */
export function errorMessage(e, locale = 'id-ID') {
    const s = e?.status;
    if (s === 422) return t(locale, 'error.rejected');
    if (s === 502) return t(locale, 'error.market502');
    if (s === 504) return t(locale, 'error.market504');
    if (s >= 500) return t(locale, 'error.server');
    if (s) return t(locale, 'error.requestFailed');
    // fetch() network failures are TypeErrors; our own thrown messages are
    // already translated.
    return e instanceof TypeError ? t(locale, 'error.network') : (e?.message || t(locale, 'error.requestFailed'));
}

/**
 * Today's date as "YYYY-MM-DD" in the user's own time zone. new Date()
 * .toISOString() is UTC, which is still "yesterday" in Jakarta until 07:00.
 */
export function todayIso(d = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Fraction as percent with up to `digits` decimals: 0.045 → "4,5%", 0.05 → "5%". */
export function formatPercentShort(value, locale = 'id-ID', digits = 2) {
    if (value == null || isNaN(value)) return '-';
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value * 100)}%`;
}
