// Fund and stock rows: { symbol | name, date, installment_amount (money in),
// withdrawal (money out), dividends, current_value }. Return math lives in
// src/calc/holdings.rs.

/** Same stock or fund: "BBCA", "bbca " and "BBCA.JK" are one holding. */
export function holdingKey(name) {
    return String(name ?? '').trim().toUpperCase().replace(/\.JK$/, '');
}
export const nameOf = (row) => row.symbol ?? row.name ?? '';

/** Stock rows used to split purchases over two fields; they are one now. */
export function upgradeStocks(rows) {
    return (rows || []).map(e => {
        if (e.new_share_purchases === undefined) return e;
        const { new_share_purchases: extra, ...rest } = e;
        return Number(extra) ? { ...rest, installment_amount: (Number(e.installment_amount) || 0) + Number(extra) } : rest;
    });
}

/** Newest row of a holding, or -1. */
export function latestRowOf(rows, name) {
    const key = holdingKey(name);
    return rows.reduce((best, e, i) =>
        holdingKey(nameOf(e)) === key && (best < 0 || String(e.date) >= String(rows[best].date)) ? i : best, -1);
}

/** Portfolio rows (all holdings combined per date) before the first calculation. */
export function estimateHoldings(entries) {
    const num = (v) => Number(v) || 0;
    const rows = (entries || []).filter(e => e?.date).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const value = new Map(), firstDate = new Map(), firstDeposit = new Map();
    for (const e of rows) {
        const key = holdingKey(nameOf(e));
        if (!firstDate.has(key)) firstDate.set(key, e.date);
        if (firstDate.get(key) === e.date) firstDeposit.set(key, (firstDeposit.get(key) || 0) + num(e.installment_amount));
    }
    return [...new Set(rows.map(e => e.date))].map(date => {
        const point = { date, opening_value: 0, installment_amount: 0, withdrawal: 0, dividends: 0, current_value: 0 };
        const today = rows.filter(e => e.date === date);
        for (const e of today) {
            value.set(holdingKey(nameOf(e)), num(e.current_value));
            for (const k of ['installment_amount', 'withdrawal', 'dividends']) point[k] += num(e[k]);
        }
        for (const [key, first] of firstDate) {
            // A first value without a deposit is money that was already there.
            if (first !== date || firstDeposit.get(key) > 0) continue;
            point.opening_value += value.get(key) + today.filter(e => holdingKey(nameOf(e)) === key).reduce((s, e) => s + num(e.withdrawal), 0);
        }
        point.current_value = [...value.values()].reduce((s, v) => s + v, 0);
        return point;
    });
}
