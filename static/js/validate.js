import { t } from './i18n.js';
import { holdingKey, nameOf } from './holdings.js';

// Client-side field checks that mirror the server bounds, so a bad value is
// caught with a translated, field-named message before the request (the
// server's own 422 text is English and uses API field names).
//
// rule: { key, label: i18n key, min?, max?, gt?: true (min exclusive),
//         int?: true, optional?: true (blank allowed) }
const num = (v, locale) => new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(v);

export function fieldError(values, rules, locale) {
    for (const r of rules) {
        const raw = values[r.key];
        const field = r.text ?? t(locale, r.label);
        const blank = raw === '' || raw == null;
        if (blank && r.optional) continue;
        const v = Number(raw);
        if (blank || !Number.isFinite(v)) return t(locale, 'validate.number', { field });
        if (r.int && !Number.isInteger(v)) return t(locale, 'validate.int', { field });
        if (r.min != null && (r.gt ? v <= r.min : v < r.min)) {
            return t(locale, r.gt ? 'validate.gt' : 'validate.min', { field, min: num(r.min, locale) });
        }
        if (r.max != null && v > r.max) return t(locale, 'validate.max', { field, max: num(r.max, locale) });
    }
    return '';
}

/** First problem in a fund or stock ledger, or ''. `outField` names the
 *  money-out column for people who typed a negative deposit. */
export function rowsError(rows, locale, outField) {
    const keys = rows.map(e => holdingKey(nameOf(e)));
    const named = keys.some(Boolean);
    const seen = new Set();
    for (const [i, e] of rows.entries()) {
        const row = i + 1;
        if (String(e.current_value ?? '').trim() === '') return t(locale, 'validate.rowValue', { row });
        if (['installment_amount', 'withdrawal', 'dividends', 'current_value'].some(k => Number(e[k]) < 0)) {
            return t(locale, 'validate.rowNegative', { row, field: outField });
        }
        // Without names there is no telling which fund or stock a row is.
        if (!keys[i] && (named || seen.has(e.date))) return t(locale, 'validate.rowName', { row });
        seen.add(e.date);
    }
    return new Set(rows.map(e => e.date)).size < 2 ? t(locale, 'validate.twoDates') : '';
}
